-- A linked receipt belongs to its paid invoice and never consumes a number.
ALTER TABLE invoices ADD COLUMN adsonbread TEXT CHECK (adsonbread IS NULL OR json_valid(adsonbread));
CREATE UNIQUE INDEX adsonbread_source ON invoices(business_id, json_extract(adsonbread,'$.sourceId')) WHERE adsonbread IS NOT NULL;
CREATE UNIQUE INDEX adsonbread_reference ON invoices(business_id, json_extract(adsonbread,'$.paymentReference')) WHERE adsonbread IS NOT NULL;
