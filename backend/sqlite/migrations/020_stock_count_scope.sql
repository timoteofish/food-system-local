ALTER TABLE stock_counts ADD COLUMN scope TEXT NOT NULL DEFAULT 'usable' CHECK (scope IN ('usable', 'physical'));
