-- Based on the 2025 Web Almanac performance chapter's speculation rules query.
-- Supply @crawl_date (DATE) and @max_rank (INT64). Dry-run and cap bytes billed.
WITH pages AS (
  SELECT
    page AS url,
    rank,
    custom_metrics.performance.speculation_rules AS rules
  FROM `httparchive.crawl.pages`
  WHERE date = @crawl_date AND client = 'desktop' AND is_root_page AND rank <= @max_rank
), candidates AS (
  SELECT
    url,
    rank,
    ARRAY_LENGTH(JSON_QUERY_ARRAY(rules.htmlRules)) AS inline_rule_sets,
    ARRAY_LENGTH(JSON_QUERY_ARRAY(rules.httpHeaderRules)) AS header_rule_sets,
    ARRAY(
      SELECT DISTINCT action
      FROM UNNEST(ARRAY_CONCAT(
        IFNULL(JSON_QUERY_ARRAY(rules.htmlRules), []),
        IFNULL(JSON_QUERY_ARRAY(rules.httpHeaderRules), [])
      )) AS rule
      CROSS JOIN UNNEST(REGEXP_EXTRACT_ALL(TO_JSON_STRING(rule), r'"(prefetch|prerender)\\?"\s*:')) AS action
    ) AS actions
  FROM pages
)
SELECT * EXCEPT(actions), 'prefetch' IN UNNEST(actions) AS has_prefetch,
  'prerender' IN UNNEST(actions) AS has_prerender
FROM candidates
WHERE ARRAY_LENGTH(actions) > 0
ORDER BY rank, url
