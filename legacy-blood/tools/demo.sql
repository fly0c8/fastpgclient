-- A small shop, used by the live tests and for trying the client out.
DROP SCHEMA IF EXISTS shop CASCADE;
CREATE SCHEMA shop;
COMMENT ON SCHEMA shop IS 'Demo shop';
CREATE TYPE shop.status AS ENUM ('new', 'paid', 'shipped', 'cancelled');
CREATE DOMAIN shop.email AS text CHECK (VALUE LIKE '%@%');
CREATE TYPE shop.address AS (street text, city text);
CREATE TABLE shop.customers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    email shop.email UNIQUE,
    vip boolean NOT NULL DEFAULT false,
    joined date NOT NULL DEFAULT current_date
);
COMMENT ON TABLE shop.customers IS 'People who''ve bought something';
COMMENT ON COLUMN shop.customers.vip IS 'Gets free shipping';
CREATE TABLE shop.orders (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id bigint NOT NULL REFERENCES shop.customers ON DELETE CASCADE,
    status shop.status NOT NULL DEFAULT 'new',
    total numeric(10,2) NOT NULL CHECK (total >= 0),
    note text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_customer_idx ON shop.orders (customer_id);
CREATE INDEX orders_open_idx ON shop.orders (created_at) WHERE status = 'new';
CREATE TABLE shop."Odd Table" ("Key A" int, "key'b" text, val text, PRIMARY KEY ("Key A", "key'b"));
CREATE TABLE shop.no_key (a int, b text);
CREATE TABLE shop.events (at date NOT NULL, what text) PARTITION BY RANGE (at);
CREATE TABLE shop.events_2026 PARTITION OF shop.events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
CREATE VIEW shop.open_orders AS SELECT o.id, c.name, o.total FROM shop.orders o JOIN shop.customers c ON c.id = o.customer_id WHERE o.status = 'new';
CREATE MATERIALIZED VIEW shop.sales AS SELECT status, count(*) AS n, sum(total) AS total FROM shop.orders GROUP BY status;
CREATE UNIQUE INDEX sales_status ON shop.sales (status);
CREATE FUNCTION shop.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.note := coalesce(NEW.note, ''); RETURN NEW; END $$;
CREATE TRIGGER orders_touch BEFORE UPDATE ON shop.orders FOR EACH ROW EXECUTE FUNCTION shop.touch();
CREATE PROCEDURE shop.noop() LANGUAGE sql AS 'SELECT 1';
CREATE AGGREGATE shop.product(numeric) (SFUNC = numeric_mul, STYPE = numeric, INITCOND = '1');
CREATE SEQUENCE shop.tickets START 100 INCREMENT 5;
INSERT INTO shop.customers (name, email, vip) SELECT (ARRAY['Ada','Grace','Linus','Käthe','Søren','Zoë','Alan','Edsger'])[1 + i % 8] || ' ' || i, 'user' || i || '@example.com', i % 7 = 0 FROM generate_series(1, 2000) i;
INSERT INTO shop.orders (customer_id, status, total, note, created_at) SELECT 1 + i % 2000, (ARRAY['new','paid','shipped','cancelled'])[1 + i % 4]::shop.status, (i * 37 % 100000) / 100.0, CASE WHEN i % 5 = 0 THEN 'gift ' || i END, now() - i * interval '7 minutes' FROM generate_series(1, 50000) i;
INSERT INTO shop."Odd Table" VALUES (1, 'it''s', 'one'), (2, 'b\s', NULL);
REFRESH MATERIALIZED VIEW shop.sales;
ANALYZE;
