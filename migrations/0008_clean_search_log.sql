-- Remove robot searches for the structured-data template ("{search_term_string}").
DELETE FROM search_log WHERE query LIKE '%{%' OR query LIKE '%}%';
