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

// keysQuery lists a table's primary key columns in key order.
func keysQuery(id string) string {
	return withOid(`SELECT a.attname FROM pg_catalog.pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(n, pos)
JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n
WHERE i.indrelid = {o} AND i.indisprimary ORDER BY k.pos`, id)
}
