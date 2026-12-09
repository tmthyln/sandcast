# Playground datasets

Test inputs for the playground's chart tools. Each one is in a format a chart can't use
directly, so an agent has to reshape it with sandcast first. `index.ts` holds the catalog an
agent is shown; `build.mjs` regenerates `data/`:

```bash
npm pack vega-datasets@2.11.0 && tar xzf vega-datasets-2.11.0.tgz
node demo/datasets/build.mjs package/data
```

Generation is deterministic. The real datasets come from
[vega-datasets](https://github.com/vega/vega-datasets) 2.11.0, the same sources the d3 gallery
uses.

## Real data, reshaped

| Handle | Source | Reshaped as |
|---|---|---|
| `industry_unemployment` | US Bureau of Labor Statistics, unemployment by industry 2000–2010 (public domain) | Wide: one column per month; each cell is `"count (rate%)"` |
| `penguins` | Palmer Station LTER penguins (Gorman, Williams & Fraser 2014; CC0 via palmerpenguins) | Nested island → colony → birds; `"39.1 x 18.7 mm"`, `"3.75 kg"`, `n/a` |
| `cars` | Auto MPG, StatLib / UCI Machine Learning Repository | One free-text record per line; `?` for missing values |
| `gapminder` | Gapminder Foundation (CC BY 4.0) | Object keyed by country, with year → value maps; population as `"1.31B"` |
| `miserables` | Les Misérables co-appearances, Knuth, *The Stanford GraphBase* (1993) | Adjacency map with every pair listed twice; no edge list |
| `flare_files`, `flare_imports` | Flare visualization toolkit class hierarchy and imports (BSD) | Sizes as text lines with slash paths; imports as JSON lines with dotted names |
| `seattle_weather` | NOAA daily observations for Seattle, 2012–2015 (public domain) | JSON lines in US units with nested readings and `MM/DD/YYYY` dates |
| `us_population` | US census population by age and sex, 1850–2000 (IPUMS) | Sex coded 1/2; age as the lower bound of 5-year groups |

## Synthetic data, with planted patterns

| Handle | What is planted |
|---|---|
| `access_log` | 28 days of combined-format logs with `rt=` response times. From 16 Mar 14:00 UTC, about 35% of `/search` requests take about 1 s (bimodal). A nightly 02:00 export job fails with 503s, mostly on Sundays. Weekday and weekend traffic follow different daily shapes. |
| `trades` | Ticks for 4 tickers (epoch ms, cents). KLDR gaps down 18% on 12 Feb, has a long lower wick and recovers intraday. ORBT climbs steadily. VNTA and PLXO share a common factor, with PLXO at about 2× beta. |
| `survey` | 570 free-text Likert responses with messy department names. Q2 is polarized, driven by Support. Q5 is negative only in Engineering. Q3 is mostly neutral. |
| `clickstream` | 3,000 unordered sessions. 72% of `/promo/spring` landings bounce. The leaks are cart → checkout and checkout → thank-you. |
| `orders`, `fx_rates` | Locale-formatted amounts in USD, EUR, JPY and BRL plus monthly rates. Segment mix differs by region. APAC has many small orders, and its revenue ramps up through the year. Summing unconverted amounts misleads. |
