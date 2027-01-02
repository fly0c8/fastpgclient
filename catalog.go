package main

import (
	"fmt"
	"strings"
)

const (
	noStatistics   = "SELECT '' AS statistic, '' AS value WHERE false"
	noDependencies = "SELECT '' AS direction, '' AS object, '' AS restriction WHERE false"
)

var dependsClass = map[string]string{
	"table": "pg_class", "view": "pg_class", "matview": "pg_class", "sequence": "pg_class", "index": "pg_class", "column": "pg_class",
	"function": "pg_proc", "type": "pg_type", "schema": "pg_namespace", "constraint": "pg_constraint", "trigger": "pg_trigger", "extension": "pg_extension",
}

// digits keeps only digits, since ids go into SQL text.
func digits(s string) string {
	s = strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, s)
	if s == "" {
		return "0"
	}
	return s
}

func withOid(sql, id string) string {
	oid, att, _ := strings.Cut(id, ".")
	return strings.NewReplacer("{o}", digits(oid), "{a}", digits(att)).Replace(sql)
}

func childrenQuery(kind, id string) (string, error) {
	sql, ok := childrenSQL[kind]
	if !ok {
		return "", fmt.Errorf("nothing to list below %q", kind)
	}
	return withOid(sql, id), nil
}

// detailsQuery has four result sets: properties, the object's SQL, statistics and dependencies.
func detailsQuery(kind, id string) (string, error) {
	props, ok := propertiesSQL[kind]
	if !ok {
		return "", fmt.Errorf("unknown kind of object %q", kind)
	}
	stats, depends := statisticsSQL[kind], noDependencies
	if stats == "" {
		stats = noStatistics
	}
	if class := dependsClass[kind]; class != "" {
		depends = strings.ReplaceAll(dependsSQL, "CLASS", class)
	}
	return withOid(strings.Join([]string{props, ddlSQL[kind], stats, depends}, ";\n"), id), nil
}

// linksQuery lists the foreign keys between different tables among `ids`, as one row of (constraint,
// from table, to table, from column, to column) for each column, in key order. A second result set
// has their columns as (table, column, type category, whether in the primary key).
func linksQuery(ids []string) string {
	list := "0"
	for _, id := range ids {
		list += "," + digits(id)
	}
	return strings.ReplaceAll(`SELECT c.oid::text, c.conrelid::text, c.confrelid::text, a.attname::text, b.attname::text
FROM pg_catalog.pg_constraint c CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY k(a, b, pos)
JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.a
JOIN pg_catalog.pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.b
WHERE c.contype = 'f' AND c.conrelid <> c.confrelid AND c.conrelid IN ({ids}) AND c.confrelid IN ({ids})
ORDER BY c.conname, c.oid, k.pos;
SELECT a.attrelid::text, a.attname::text, t.typcategory::text, coalesce(a.attnum = ANY (i.indkey), false)::text
FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_index i ON i.indrelid = a.attrelid AND i.indisprimary
WHERE a.attrelid IN ({ids}) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attrelid, a.attnum`, "{ids}", list)
}

// keysQuery lists a table's primary key columns in key order.
func keysQuery(id string) string {
	return withOid(`SELECT a.attname FROM pg_catalog.pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(n, pos)
JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n
WHERE i.indrelid = {o} AND i.indisprimary ORDER BY k.pos`, id)
}
