-- Based on the 2025 Web Almanac performance chapter's speculation rules query.
-- Supply @crawl_date (DATE) and @max_rank (INT64). Dry-run and cap bytes billed.
WITH pages AS (
  SELECT
    page AS url,
    rank,
    custom_metrics.performance.speculation_rules AS rules
  FROM `httparchive.crawl.pages`
  WHERE date = @crawl_date AND client = 'desktop' AND is_root_page AND rank <= @max_rank
)
SELECT
  url,
  rank,
  ARRAY_LENGTH(JSON_QUERY_ARRAY(rules.htmlRules)) AS inline_rule_sets,
  ARRAY_LENGTH(JSON_QUERY_ARRAY(rules.httpHeaderRules)) AS header_rule_sets
FROM pages
WHERE EXISTS (
  SELECT 1
  FROM UNNEST(ARRAY_CONCAT(
    IFNULL(JSON_QUERY_ARRAY(rules.htmlRules), []),
    IFNULL(JSON_QUERY_ARRAY(rules.httpHeaderRules), [])
  )) AS rule
  WHERE REGEXP_CONTAINS(TO_JSON_STRING(rule), r'prefetch')
)
ORDER BY rank, url
LIMIT 5000
