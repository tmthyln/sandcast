// Example questions for the playground, each with a reference solution: the sandcast calls
// that reshape the raw data, then the chart calls whose images answer the question.
//
// Every question is chosen so that neither half is enough on its own: the raw datasets can't
// be charted directly (wide tables, nested JSON, text records, coded or locale-formatted
// values, unaggregated events), and the answers are patterns (shapes, clusters, outliers,
// seasonality, flows) that a table of numbers hides. `answer` records what the charts show,
// for grading agents; `dogfood` records how an agent fared on it.
import type { RunRequest } from '../src/types.ts';

export type Step =
  | { tool: 'sandcast'; input: RunRequest }
  | { tool: string; input: Record<string, unknown> };

export interface Question {
  id: string;
  datasets: string[];
  question: string;
  /** Chart tools the reference solution uses. */
  charts: string[];
  steps: Step[];
  /** What a correct answer says, for grading. */
  answer: string;
  /** Why both transformation and visualization are needed. */
  why: string;
  /**
   * What happened when an agent (Claude Sonnet, given only the tools) answered it: whether it got
   * there, and how much it said the charts added beyond sandcast's tables (1–5).
   */
  dogfood: string;
}

const sql = (as: string, program: string): Step => ({ tool: 'sandcast', input: { lang: 'sql', as, program } });
const jq = (as: string, input: string, program: string): Step => ({ tool: 'sandcast', input: { lang: 'jq', as, input, program } });
const chart = (tool: string, input: Record<string, unknown>): Step => ({ tool, input });

// Shared preparation steps.
const IND_LONG = sql('ind_long', `SELECT Industry AS industry, strptime(month, '%Y-%m')::DATE AS month,
  regexp_extract(cell, '^(\\d+)', 1)::INT AS unemployed,
  regexp_extract(cell, '\\(([\\d.]+)%', 1)::DOUBLE AS rate
FROM (UNPIVOT industry_unemployment ON COLUMNS(* EXCLUDE Industry) INTO NAME month VALUE cell)`);

const BIRDS = jq('birds', 'penguins', `.islands[] | .island as $island | .colonies[] | (.species | split(" ")[0]) as $species | .birds[]
| def num: if . == "n/a" then null else split(" ")[0] | tonumber end;
{island: $island, species: $species, sex,
 bill_length: (.bill | num),
 bill_depth: (.bill | if . == "n/a" then null else split(" ")[2] | tonumber end),
 flipper_mm: (.flipper | num),
 mass_g: (.mass | if . == "n/a" then null else (num * 1000 | round) end)}`);

const CARS = sql('car_specs', `SELECT regexp_extract(line, '^\\[(\\d{4})\\]', 1)::INT AS year,
  regexp_extract(line, '^\\[\\d{4}\\] (.*) \\(\\w+\\) --', 1) AS name,
  regexp_extract(line, '\\((\\w+)\\) --', 1) AS origin,
  TRY_CAST(regexp_extract(line, 'mpg=([\\d.]+)', 1) AS DOUBLE) AS mpg,
  regexp_extract(line, 'cyl=(\\d+)', 1)::INT AS cylinders,
  TRY_CAST(regexp_extract(line, 'disp=([\\d.]+)', 1) AS DOUBLE) AS displacement,
  TRY_CAST(regexp_extract(line, 'hp=([\\d.]+)', 1) AS DOUBLE) AS horsepower,
  regexp_extract(line, 'lbs=(\\d+)', 1)::INT AS weight_lbs,
  TRY_CAST(regexp_extract(line, '0-60=([\\d.]+)s', 1) AS DOUBLE) AS zero_to_60_s
FROM cars`);

const GAPMINDER = jq('gm', 'gapminder', `to_entries[] | .key as $country | .value as $v | $v.life_expectancy | keys[] as $y
| {country: $country, region: $v.region, year: ($y | tonumber),
   life_expectancy: $v.life_expectancy[$y], fertility: $v.babies_per_woman[$y],
   population: ($v.population[$y] | (.[-1:]) as $u | (.[:-1] | tonumber) * (if $u == "B" then 1e9 elif $u == "M" then 1e6 else 1e3 end))}`);

const MIS_EDGES = jq('mis_edges', 'miserables', `to_entries[] | .key as $a | .value.appears_with | to_entries[] | select($a < .key) | {source: $a, target: .key, chapters: .value}`);
const MIS_NODES = jq('mis_nodes', 'miserables', `to_entries[] | {id: .key, community: "group \\(.value.group)", chapters_shared: (.value.appears_with | [.[]] | add)}`);

const WX = sql('wx', `SELECT strptime(day, '%m/%d/%Y')::DATE AS date, obs.rain_in AS rain_in, obs.hi_F AS hi_f, obs.lo_F AS lo_f, sky FROM seattle_weather`);

const REQ = sql('req', `SELECT strptime(regexp_extract(line, '\\[([^ \\]]+)', 1), '%d/%b/%Y:%H:%M:%S') AS ts,
  regexp_extract(line, '"([A-Z]+) ', 1) AS method,
  regexp_replace(regexp_extract(line, '"[A-Z]+ ([^ ?]+)', 1), '/\\d+$', '/:id') AS endpoint,
  regexp_extract(line, '" (\\d{3}) ', 1)::INT AS status,
  regexp_extract(line, ' rt=([\\d.]+)', 1)::DOUBLE AS rt_s,
  regexp_extract(line, '"([^"]*)" rt=', 1) AS agent
FROM access_log`);

const OHLC = sql('daily', `SELECT sym, epoch_ms(ts)::DATE AS day,
  arg_min(px, ts) / 100 AS open, max(px) / 100 AS high, min(px) / 100 AS low, arg_max(px, ts) / 100 AS close, sum(qty) AS volume
FROM trades GROUP BY ALL ORDER BY sym, day`);

const SURVEY = sql('answers', `SELECT respondent,
  CASE WHEN lower(trim(department)) LIKE 'eng%' THEN 'Engineering'
       WHEN lower(department) LIKE '%support%' THEN 'Support'
       WHEN lower(trim(department)) IN ('marketing', 'mktg') THEN 'Marketing'
       WHEN lower(trim(department)) = 'sales' THEN 'Sales'
       WHEN lower(trim(department)) = 'finance' THEN 'Finance' END AS department,
  statement,
  CASE lower(trim(response)) WHEN 'strongly disagree' THEN 'Strongly disagree' WHEN 'disagree' THEN 'Disagree'
       WHEN 'neutral' THEN 'Neutral' WHEN 'agree' THEN 'Agree' WHEN 'strongly agree' THEN 'Strongly agree' END AS response
FROM (UNPIVOT survey ON COLUMNS('^Q') INTO NAME statement VALUE response)
WHERE lower(trim(response)) NOT IN ('', 'n/a')`);
const LIKERT = ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'];

const ORDERS_USD = sql('orders_usd', `WITH p AS (
  SELECT *, CASE WHEN amount LIKE 'R$%' THEN 'BRL' WHEN amount LIKE '€%' THEN 'EUR' WHEN amount LIKE '¥%' THEN 'JPY' ELSE 'USD' END AS currency,
         regexp_replace(amount, '^[^0-9]+', '') AS num
  FROM orders)
SELECT order_id, placed, region, segment, p.currency,
  (CASE WHEN p.currency IN ('EUR', 'BRL') THEN replace(replace(num, '.', ''), ',', '.') ELSE replace(num, ',', '') END)::DOUBLE
    * coalesce(f.usd_per_unit, 1) AS usd
FROM p LEFT JOIN fx_rates f ON f.currency = p.currency AND f.month = strftime(placed, '%Y-%m')`);

export const QUESTIONS: Question[] = [
  {
    id: 'recession-by-industry',
    datasets: ['industry_unemployment'],
    question: 'Which industries saw the largest relative rise in unemployment in the 2008–09 recession, compared with their own pre-recession level? Were any of them also hit by the 2001 downturn?',
    charts: ['chart_horizon', 'chart_stacked_area'],
    steps: [
      IND_LONG,
      sql('ind_change', `WITH base AS (SELECT industry, avg(unemployed) AS b FROM ind_long WHERE year(month) = 2007 GROUP BY ALL)
SELECT industry, month, unemployed / b - 1 AS change_vs_2007 FROM ind_long JOIN base USING (industry)`),
      chart('chart_horizon', { data: 'ind_change', x: 'month', y: 'change_vs_2007', series: 'industry', title: 'Unemployed persons, change vs 2007 average' }),
      chart('chart_stacked_area', { data: 'ind_long', x: 'month', y: 'unemployed', series: 'industry', offset: 'wiggle', title: 'Unemployed persons by industry (thousands)' }),
    ],
    answer: 'Relative to their own 2007 level, Mining and Extraction rose most (+256% on average in 2009, peaking near 5× its 2007 level), then Manufacturing (+168%), Agriculture (noisy and seasonal), Information (+144%) and Construction (+134%, peaking above 3×); Leisure and hospitality and Government rose least. Information and Manufacturing were already elevated in 2001–2003 (the dot-com downturn), while Construction and Education and Health barely moved then. Construction climbs earliest, through 2008.',
    why: 'The data is wide with two numbers packed in each cell, so it must be unpivoted and parsed, then indexed to each industry’s own 2007 level (absolute counts are dominated by big industries). The horizon chart then shows timing and depth across 14 industries at once.',
    dogfood: 'Correct (smoothed with a 12-month rolling mean, which also works). Chart 3/5: the index chart showed the 2001 bump vs the 2008 wall; it hit the 8-series cap on chart_index and filtered.',
  },
  {
    id: 'seasonal-industries',
    datasets: ['industry_unemployment'],
    question: 'Which industries have strongly seasonal unemployment, and in which months does each peak? Use the pre-recession years so the trend does not swamp the season.',
    charts: ['chart_heatmap'],
    steps: [
      IND_LONG,
      sql('ind_season', `SELECT industry, strftime(month, '%b') AS calendar_month,
  avg(rate) / avg(avg(rate)) OVER (PARTITION BY industry) AS rate_vs_industry_mean
FROM ind_long WHERE year(month) BETWEEN 2000 AND 2007 GROUP BY industry, calendar_month`),
      chart('chart_heatmap', { data: 'ind_season', x: 'calendar_month', y: 'industry', value: 'rate_vs_industry_mean', x_order: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], title: 'Unemployment rate by calendar month, relative to each industry’s mean (2000–2007)' }),
    ],
    answer: 'Agriculture and Construction peak in winter (Dec–Mar, Jan–Feb strongest; Construction is lowest Jun–Oct) and Mining and Extraction is also highest in Jan–Feb. Government and Education and Health peak in summer (Jun–Aug: school-year jobs). Most other industries are nearly flat.',
    why: 'Seasonality only shows after unpivoting, averaging by calendar month across years and normalizing within each industry (otherwise high-unemployment industries dominate the color scale). The heatmap then shows winter peaks and summer peaks at a glance, which a 14 × 12 table hides.',
    dogfood: 'Correct. Chart 4/5: the 14 × 12 heatmap gave peak months at a glance where the 168-row table was truncated.',
  },
  {
    id: 'penguin-simpsons-paradox',
    datasets: ['penguins'],
    question: 'Across all penguins, how is bill depth related to bill length? Does the same relationship hold within each species? What separates Gentoo penguins from the other two species?',
    charts: ['chart_scatterplot_matrix'],
    steps: [
      BIRDS,
      chart('chart_scatterplot_matrix', { data: 'birds', columns: ['bill_length', 'bill_depth', 'flipper_mm', 'mass_g'], color: 'species', title: 'Palmer penguins' }),
    ],
    answer: 'Pooled, bill depth falls as bill length rises (r ≈ −0.24), but within every species the relationship is positive (r ≈ 0.39 Adelie, 0.64 Gentoo, 0.65 Chinstrap): Simpson’s paradox. Gentoo form a separate cluster with shallow bills (13–17 mm), long flippers (≈ 210–230 mm) and the heaviest bodies; Adelie have short bills, Chinstrap long bills with deep bills.',
    why: 'The measurements are nested three levels deep and packed in strings with units ("39.1 x 18.7 mm", "3.75 kg"), so they must be flattened and parsed. A pooled correlation computed in SQL gives the misleading sign; only the colored scatterplot shows that each species cluster slopes the other way (Simpson’s paradox).',
    dogfood: "Correct, found the paradox. Chart 5/5: correlations alone don't show clusters sloping against the pooled trend.",
  },
  {
    id: 'penguin-dimorphism',
    datasets: ['penguins'],
    question: 'How large is the difference in body mass between male and female penguins in each species, and do the sexes overlap? Is flipper length a cleaner species marker than mass?',
    charts: ['chart_box_plot', 'chart_beeswarm'],
    steps: [
      BIRDS,
      sql('sexed', `SELECT species, CASE sex WHEN 'M' THEN 'male' ELSE 'female' END AS sex, mass_g, flipper_mm FROM birds WHERE sex IS NOT NULL AND mass_g IS NOT NULL`),
      chart('chart_box_plot', { data: 'sexed', group: 'species', value: 'mass_g', color: 'sex', title: 'Body mass by species and sex (g)' }),
      chart('chart_beeswarm', { data: 'sexed', x: 'flipper_mm', group: 'species', color: 'sex', title: 'Flipper length (mm)' }),
    ],
    answer: 'Males are heavier in every species: median ≈ 4.0 vs 3.4 kg (Adelie), 3.95 vs 3.55 kg (Chinstrap), 5.5 vs 4.7 kg (Gentoo); within Adelie and Chinstrap the sexes overlap substantially, while Gentoo’s sexes overlap little. Flipper length separates Gentoo cleanly from the others (≈ 205–231 mm vs 172–212 mm) but does not separate Adelie from Chinstrap.',
    why: 'Mass is stored as text in kilograms and sex is coded or missing, so both need parsing and filtering. Overlap between groups and the spread of individuals are what the box plot and beeswarm show; group means alone would not.',
    dogfood: 'Correct. Chart 4/5: overlap is easier to see than to read from min/max tables.',
  },
  {
    id: 'cars-oil-crisis',
    datasets: ['cars'],
    question: 'How did the typical weight and fuel economy of American, European and Japanese cars change from 1970 to 1982? Did they converge?',
    charts: ['chart_connected_scatter'],
    steps: [
      CARS,
      sql('car_years', `SELECT origin, 1900 + year % 100 AS model_year, avg(weight_lbs) AS avg_weight_lbs, avg(mpg) AS avg_mpg
FROM car_specs WHERE mpg IS NOT NULL GROUP BY ALL`),
      chart('chart_connected_scatter', { data: 'car_years', x: 'avg_weight_lbs', y: 'avg_mpg', order: 'model_year', series: 'origin', title: 'Average weight vs fuel economy by model year' }),
    ],
    answer: 'US cars started far heavier and thirstier (≈ 3,700 lb, 15 mpg in 1970) and stayed so until about 1976, then moved sharply to lighter, more efficient cars (≈ 2,700 lb, 29 mpg by 1982, after the oil shocks and fuel-economy rules). Japanese and European cars stayed light (≈ 2,200–2,600 lb) throughout, and their fuel economy jumped from ≈ 25 to ≈ 34–37 mpg around 1980. The fleets converged in weight but US cars still trailed in mpg in 1982.',
    why: 'Each car is a free-text record that must be parsed with regexes (with "?" for missing values), then averaged per origin and year. The connected scatterplot shows the paths of the three fleets through weight–mpg space over time, which is the whole question.',
    dogfood: 'Correct (used medians and two line charts). Chart 3/5: a pivot table told much of the same story; the connected scatter is the stronger form.',
  },
  {
    id: 'cars-tradeoffs',
    datasets: ['cars'],
    question: 'Which engineering attributes of these cars trade off against each other, and do cars with different cylinder counts form distinct groups?',
    charts: ['chart_parallel_coordinates'],
    steps: [
      CARS,
      sql('car_dims', `SELECT cylinders || ' cyl' AS cyl, mpg, displacement, horsepower, weight_lbs, zero_to_60_s
FROM car_specs WHERE mpg IS NOT NULL AND horsepower IS NOT NULL AND cylinders IN (4, 6, 8) ORDER BY cylinders`),
      chart('chart_parallel_coordinates', { data: 'car_dims', dimensions: ['mpg', 'displacement', 'horsepower', 'weight_lbs', 'zero_to_60_s'], color: 'cyl', title: 'Car attributes by cylinder count' }),
    ],
    answer: 'mpg trades off against displacement, horsepower and weight (lines cross between those axes); displacement, horsepower and weight move together. Cylinder count forms clear bands: 4-cylinder cars are light, low-power and high-mpg; 8-cylinder cars are heavy, powerful and low-mpg; 6-cylinder cars sit between. Slower 0–60 times go with the efficient 4-cylinder cars.',
    why: 'The text records need parsing and cleaning (missing mpg/hp, rare 3- and 5-cylinder cars). Five attributes at once are hard to compare in a table; in parallel coordinates the crossing lines between mpg and displacement/horsepower/weight show the trade-offs, and the cylinder groups appear as bands.',
    dogfood: 'Correct. Chart 4/5: SPLOM and parallel coordinates showed the bands and where 6-cylinder cars overlap; correlations answered the trade-off part alone.',
  },
  {
    id: 'demographic-transition',
    datasets: ['gapminder'],
    question: 'Among the five most populous countries in 2005, which went through the demographic transition (falling fertility, rising life expectancy) fastest, and when? Are there any reversals?',
    charts: ['chart_connected_scatter'],
    steps: [
      GAPMINDER,
      sql('big5', `SELECT country, year, fertility, life_expectancy FROM gm
WHERE country IN (SELECT country FROM gm WHERE year = 2005 ORDER BY population DESC LIMIT 5)`),
      chart('chart_connected_scatter', { data: 'big5', x: 'fertility', y: 'life_expectancy', order: 'year', series: 'country', title: 'Babies per woman vs life expectancy, 1955–2005' }),
    ],
    answer: 'China moved fastest: fertility fell from ≈ 6 in 1970 to ≈ 2.7 by 1980 and below 2 by 1995 while life expectancy rose to ≈ 73. It also shows the sharpest reversal: life expectancy collapsed to ≈ 28 in 1960 (the Great Leap Forward famine) with fertility dipping, then recovered by 1965. India and Indonesia transitioned slowly and were still near 3 babies per woman in 2005; Brazil fell from ≈ 6 to ≈ 2; the United States moved little (already low fertility), with the baby-boom fertility of ≈ 3.5 in 1955 falling to ≈ 2.',
    why: 'The JSON is keyed by country with year-keyed maps and populations as text ("1.31B"), so it must be flattened to rows and parsed to rank by population. The connected scatterplot shows each country’s path, its speed and its reversals.',
    dogfood: 'Correct, including the 1960 China reversal. Chart 5/5: the paths and the loop are the answer.',
  },
  {
    id: 'life-expectancy-ranks',
    datasets: ['gapminder'],
    question: 'Among the ten most populous countries in 2005, how did their ranking by life expectancy change between 1955 and 2005? Who climbed and who fell?',
    charts: ['chart_bump'],
    steps: [
      GAPMINDER,
      sql('le_rank', `WITH top AS (SELECT country FROM gm WHERE year = 2005 ORDER BY population DESC LIMIT 10)
SELECT country, year, row_number() OVER (PARTITION BY year ORDER BY life_expectancy DESC) AS rank
FROM gm WHERE country IN (SELECT country FROM top)`),
      chart('chart_bump', { data: 'le_rank', x: 'year', series: 'country', rank: 'rank', title: 'Life expectancy rank among the 10 most populous countries' }),
    ],
    answer: 'Japan overtook the United States for first place in 1965 and kept it; China plunged to last in 1960 (famine), then jumped to 4th by 1965 and stayed there; Mexico rose into 3rd. Bangladesh climbed from last to 7th by 1995, while Pakistan fell (from 6th to 9th) and Nigeria sank to last from 1990.',
    why: 'Needs flattening, population parsing to pick the top ten, and a window function to rank within each year. The bump chart makes eleven rankings of ten countries readable as trajectories.',
    dogfood: 'Correct. Chart 4/5: crossovers are clearer than in a rank pivot table.',
  },
  {
    id: 'miserables-network',
    datasets: ['miserables'],
    question: 'Who are the central characters of Les Misérables by co-appearance, which ones bridge otherwise separate communities, and which communities interact most with each other?',
    charts: ['chart_force_graph', 'chart_chord'],
    steps: [
      MIS_EDGES,
      MIS_NODES,
      chart('chart_force_graph', { links: 'mis_edges', weight: 'chapters', nodes: 'mis_nodes', group: 'community', size: 'chapters_shared', title: 'Les Misérables co-appearance network' }),
      sql('community_links', `SELECT a.community AS from_community, b.community AS to_community, sum(chapters) AS chapters
FROM mis_edges e JOIN mis_nodes a ON a.id = e.source JOIN mis_nodes b ON b.id = e.target
WHERE a.community <> b.community GROUP BY ALL`),
      chart('chart_chord', { data: 'community_links', source: 'from_community', target: 'to_community', value: 'chapters', directed: false, title: 'Co-appearances between communities' }),
    ],
    answer: 'Valjean is the hub (most shared chapters, ≈ 158) and the main bridge, linking 6 other communities; Marius, Enjolras and Courfeyrac anchor the dense student/barricade community (group 8); Javert and Thénardier (5 other communities each), Cosette, Gavroche and Marius also bridge. The strongest cross-community ties are Valjean’s group with the Thénardier group (group 4) and with Cosette’s group (group 5), and Cosette’s group with the students (group 8); the bishop’s circle (Myriel) and Fantine’s circle hang off Valjean.',
    why: 'The adjacency map lists every pair twice and has no edge list, so it must be turned into deduplicated edges and a node table, then aggregated to community pairs. The network layout shows hubs and bridges; the chord shows which communities are bound together.',
    dogfood: 'Correct. Force graph 4/5; chord 2/5 (a table of group pairs was as clear).',
  },
  {
    id: 'flare-hotspots',
    datasets: ['flare_files', 'flare_imports'],
    question: 'In the Flare codebase, which packages hold most of the code, and which files are imported by the most other modules? Are the most-depended-on files also the biggest?',
    charts: ['chart_treemap'],
    steps: [
      sql('files', `SELECT regexp_extract(line, '(\\d+)', 1)::INT AS bytes, regexp_extract(line, '(\\S+)\\.as$', 1) AS path FROM flare_files`),
      sql('fan_in', `SELECT replace(imported, '.', '/') AS path, count(*) AS importers FROM (SELECT unnest(imports) AS imported FROM flare_imports) GROUP BY ALL`),
      sql('files_fan_in', `SELECT path, bytes, coalesce(importers, 0) AS importers FROM files LEFT JOIN fan_in USING (path)`),
      chart('chart_treemap', { data: 'files_fan_in', path: 'path', value: 'bytes', color: 'importers', title: 'Flare source files: area = size, color = number of importing modules' }),
    ],
    answer: 'vis holds about half of the code (≈ 430 KB of ≈ 960 KB), then util, animate and query. The most-imported files are animate/Transitioner (39 importers), vis/data/Data (33), util/Property and vis/data/NodeSprite (29 each), query/methods/or (28), util/Arrays (26). Some are large (Transitioner, Data, NodeSprite ≈ 20 KB) but several heavily imported files are small (Property, Arrays, or with 323 bytes), so size and fan-in are only loosely related.',
    why: 'File sizes and imports are in different files with different naming schemes (slashes and .as vs dots), so the import lists must be unnested, counted and joined back by a normalized path. The treemap shows size and fan-in together across 220 files.',
    dogfood: 'Correct (r ≈ 0.38 between size and fan-in). Chart 4/5: size and fan-in together across 220 files.',
  },
  {
    id: 'flare-coupling',
    datasets: ['flare_imports'],
    question: 'How are Flare’s top-level packages coupled? Which package is the foundation that everything imports, and which depends on the most others?',
    charts: ['chart_chord'],
    steps: [
      sql('pkg_imports', `SELECT split_part(module, '.', 2) AS importer, split_part(imported, '.', 2) AS imported_pkg, count(*) AS imports
FROM (SELECT module, unnest(imports) AS imported FROM flare_imports)
WHERE split_part(module, '.', 2) <> split_part(imported, '.', 2) GROUP BY ALL`),
      chart('chart_chord', { data: 'pkg_imports', source: 'importer', target: 'imported_pkg', value: 'imports', title: 'Imports between Flare packages (arrow points to the imported package)' }),
    ],
    answer: 'util is the foundation: imported 131 times by other packages and imports none. vis is the biggest importer (164 imports out) and is also imported by others; analytics imports from vis, util, animate (57 out) but nothing imports it; query and flex are leaf consumers; animate and scale are mid-level libraries used by vis.',
    why: 'Module-level import lists must be unnested and rolled up to package pairs. The directed chord diagram shows at once which packages are sources and which are sinks.',
    dogfood: 'Correct. Chord 2/5 at first (it included self-links, which now trigger a note); an importer × imported heatmap rated 4/5.',
  },
  {
    id: 'seattle-seasons',
    datasets: ['seattle_weather'],
    question: 'When is Seattle reliably dry, and how does the temperature distribution shift through the year? Did any year stand out?',
    charts: ['chart_calendar', 'chart_ridgeline'],
    steps: [
      WX,
      chart('chart_calendar', { data: 'wx', date: 'date', value: 'rain_in', title: 'Daily rainfall (inches)' }),
      sql('wx_month', `SELECT strftime(date, '%b') AS month, hi_f FROM wx`),
      chart('chart_ridgeline', { data: 'wx_month', group: 'month', value: 'hi_f', order: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], title: 'Distribution of daily highs by month (°F)' }),
    ],
    answer: 'July is reliably dry (≈ 90% of days without rain), August and May–June mostly dry; November–February are wettest (only ≈ 35–40% of days dry). Daily highs shift from a ≈ 45–50°F peak in winter to ≈ 75–80°F in July–August, with summer distributions much wider (hot spells to 95°F+). 2013 was the driest year and 2015 stands out with the hottest summer (mean high ≈ 80°F) and a heavy, wet late autumn; heavy single-day rain events cluster in Nov–Mar.',
    why: 'Dates are MM/DD/YYYY strings and readings are nested, so the data must be parsed and flattened. The calendar shows dry spells and wet runs day by day across four years, and the ridgeline shows each month’s whole distribution, not just its mean.',
    dogfood: 'Correct; also noted 2013 was the driest year. Chart 3/5: the tables carried the numbers, the charts the shape of the year.',
  },
  {
    id: 'warm-2015',
    datasets: ['seattle_weather'],
    question: 'Was 2015 warmer in Seattle than the 2012–2014 average? In which parts of the year, and by how much?',
    charts: ['chart_difference'],
    steps: [
      WX,
      sql('hi_by_doy', `WITH d AS (
  SELECT date, year(date) AS y, dayofyear(date) AS doy,
         avg(hi_f) OVER (ORDER BY date ROWS BETWEEN 3 PRECEDING AND 3 FOLLOWING) AS hi7
  FROM wx)
SELECT DATE '2015-01-01' + (doy - 1)::INT AS day_of_year, avg(hi7) FILTER (WHERE y = 2015) AS hi_2015, avg(hi7) FILTER (WHERE y < 2015) AS hi_2012_2014
FROM d WHERE doy <= 365 GROUP BY doy ORDER BY doy`),
      chart('chart_difference', { data: 'hi_by_doy', x: 'day_of_year', a: 'hi_2015', b: 'hi_2012_2014', title: 'Daily high, 7-day mean: 2015 vs 2012–2014 average (°F)' }),
    ],
    answer: 'Yes: 2015 ran warmer for most of the first seven months — about +5–6°F in Jan–Mar (a warm winter) and up to ≈ +9°F in June (heat wave) — then was close to average in August and cooler in September and November, ending near average in December.',
    why: 'Needs date parsing, smoothing with a window function and a pivot to align each day of 2015 with the same day in earlier years. The difference chart shows where 2015 ran warm or cool across the whole year.',
    dogfood: 'Correct (by month rather than by day). Chart 4/5: the sign pattern is immediate.',
  },
  {
    id: 'aging-population',
    datasets: ['us_population'],
    question: 'How did the age structure of the US population change between 1900, 1950 and 2000? Where is the baby boom visible?',
    charts: ['chart_grouped_bar', 'chart_diverging_stacked_bar'],
    steps: [
      sql('age_share', `SELECT CASE WHEN age = 90 THEN '90+' ELSE age || '-' || (age + 4) END AS age_group, year::VARCHAR AS census,
  sum(people) / sum(sum(people)) OVER (PARTITION BY year) AS share
FROM us_population WHERE year IN (1900, 1950, 2000) GROUP BY age, year ORDER BY age, year`),
      chart('chart_grouped_bar', { data: 'age_share', x: 'age_group', y: 'share', series: 'census', title: 'Share of the population by age group' }),
      sql('pyramid', `SELECT CASE WHEN age = 90 THEN '90+' ELSE age || '-' || (age + 4) END AS age_group, CASE sex WHEN 1 THEN 'Male' ELSE 'Female' END AS sex, people
FROM us_population WHERE year = 2000 ORDER BY age DESC`),
      chart('chart_diverging_stacked_bar', { data: 'pyramid', y: 'age_group', level: 'sex', value: 'people', level_order: ['Male', 'Female'], normalize: false, title: 'US population pyramid, 2000' }),
    ],
    answer: 'In 1900 the population was young and pyramid-shaped (44% under 20, 4% 65+). By 2000 the shape is a column: 28.5% under 20 and 12.4% 65+. In 2000 the bulge at ages 35–54 is the baby boom (born 1946–64); the 1950 profile shows the boom’s start as a large 0–4 group and the small 10–19 cohort born in the 1930s Depression. Women outnumber men at older ages.',
    why: 'Sex is coded 1/2 and ages are lower bounds; the totals grew about 4×, so shares within each census year are needed to compare shapes. The grouped bars and pyramid show the shape change and the boomer bulge.',
    dogfood: 'Correct. Chart 4/5 for share-by-age lines; the pyramid 3/5 (one year per chart).',
  },
  {
    id: 'search-latency-regression',
    datasets: ['access_log'],
    question: 'Did search response times change during March? If so, when exactly, and does the change affect all searches or only some?',
    charts: ['chart_multi_line', 'chart_histogram'],
    steps: [
      REQ,
      sql('search_6h', `UNPIVOT (SELECT time_bucket(INTERVAL 6 HOUR, ts) AS period, quantile_cont(rt_s, 0.5) AS p50, quantile_cont(rt_s, 0.9) AS p90
         FROM req WHERE endpoint = '/search' GROUP BY ALL)
ON p50, p90 INTO NAME percentile VALUE seconds`),
      chart('chart_multi_line', { data: 'search_6h', x: 'period', y: 'seconds', series: 'percentile', log: true, title: '/search response time per 6 hours' }),
      sql('search_rt', `SELECT CASE WHEN ts < TIMESTAMP '2026-03-16 14:00:00' THEN 'before 16 Mar 14:00' ELSE 'from 16 Mar 14:00' END AS period, rt_s FROM req WHERE endpoint = '/search'`),
      chart('chart_histogram', { data: 'search_rt', value: 'rt_s', facet: 'period', log: true, title: '/search response time distribution (s)' }),
    ],
    answer: 'Yes: starting 16 March 2026 at about 14:00 UTC (first slow request 14:08), about 36% of /search requests take ≈ 0.6–2 s (a second mode around 1 s), while the rest keep the old ≈ 85 ms profile. The median barely moves (85 → 108 ms) but p90 jumps from ≈ 0.12 s to ≈ 1.1 s: a bimodal split such as cache misses, not a uniform slowdown.',
    why: 'The log is unstructured text: timestamps, paths and response times must be extracted with regexes and query strings stripped. The p90 line pins down when it changed while the median stays flat; the histogram shows why: a second, slow mode appears rather than everything slowing down.',
    dogfood: 'Correct, to the minute. Chart 4/5: the faceted histogram made the bimodality unmistakable; the median alone under-calls it.',
  },
  {
    id: 'error-hotspot',
    datasets: ['access_log'],
    question: 'When do server errors (5xx) happen, and what is causing most of them?',
    charts: ['chart_heatmap', 'chart_stacked_bar'],
    steps: [
      REQ,
      sql('err_grid', `SELECT dayname(ts) AS weekday, hour(ts) AS hour_utc, count(*) FILTER (WHERE status >= 500) AS errors FROM req GROUP BY ALL`),
      chart('chart_heatmap', { data: 'err_grid', x: 'hour_utc', y: 'weekday', value: 'errors', y_order: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], title: '5xx responses by weekday and hour (UTC)' }),
      sql('err_daily', `SELECT strftime(ts, '%m-%d') AS day, endpoint, count(*) AS errors FROM req WHERE status >= 500 GROUP BY ALL ORDER BY day`),
      chart('chart_stacked_bar', { data: 'err_daily', x: 'day', y: 'errors', series: 'endpoint', title: '5xx responses per day by endpoint' }),
    ],
    answer: 'Nearly all 5xx errors (≈ 150 of 168) are 503s from /api/export requested by export-worker/2.3 between 02:00 and 03:00 UTC on Sundays (≈ 30–40 per Sunday); the job runs every night but fails mainly on Sundays. The rest are a trickle of /checkout 500s spread across the week.',
    why: 'Status codes, times and endpoints are buried in log lines and must be parsed and bucketed by weekday × hour. The heatmap makes a once-a-week hot spot obvious in a way a ranked table of hours would not, and the stacked bars attribute it.',
    dogfood: 'Correct, including the growing Sunday count. Chart 2/5: a per-day table was as clear. The weakest question for visualization.',
  },
  {
    id: 'earnings-gap',
    datasets: ['trades'],
    question: 'What happened to KLDR around its earnings day, and how did it trade afterwards? Compared with the other three tickers over the whole period, who did best, and do any of them move together?',
    charts: ['chart_candlestick', 'chart_index'],
    steps: [
      OHLC,
      sql('kldr', `SELECT * FROM daily WHERE sym = 'KLDR'`),
      chart('chart_candlestick', { data: 'kldr', date: 'day', open: 'open', high: 'high', low: 'low', close: 'close', title: 'KLDR daily candles' }),
      chart('chart_index', { data: 'daily', x: 'day', y: 'close', series: 'sym', title: 'Daily close relative to 5 Jan 2026' }),
    ],
    answer: 'KLDR gapped down about 18% on 12 Feb (open ≈ 66.3 vs prior close ≈ 80.6), traded to a low ≈ 64.6 and then recovered within the day to close ≈ 69.2 near its high (a long lower wick, a strong close). Afterwards it drifted up slowly to ≈ 73 by late March but never closed the gap. Over the period ORBT did best (≈ +26%, a steady climb), VNTA ended ≈ +3%, PLXO ≈ −5% and KLDR ≈ −17%. VNTA and PLXO move together (daily-return correlation ≈ 0.9), with PLXO swinging about twice as much.',
    why: 'The data is raw ticks with epoch-millisecond times and prices in cents; daily candles need first/last-by-time, max and min per day. The candle shapes (gap, wick, recovery) and the indexed lines (relative performance, co-movement) are visual patterns.',
    dogfood: 'Correct (gap ≈ −17.8%, VNTA/PLXO correlation 0.89). Chart 5/5: candles and indexed lines tell the story faster.',
  },
  {
    id: 'survey-polarization',
    datasets: ['survey'],
    question: 'Which survey statements are genuinely polarized rather than merely lukewarm, and which department drives the negative answers on the most negative statements?',
    charts: ['chart_diverging_stacked_bar'],
    steps: [
      SURVEY,
      sql('by_statement', `SELECT statement, response, count(*) AS n FROM answers GROUP BY ALL ORDER BY statement`),
      chart('chart_diverging_stacked_bar', { data: 'by_statement', y: 'statement', level: 'response', value: 'n', level_order: LIKERT, neutral: 'Neutral', title: 'Responses by statement' }),
      sql('by_dept', `SELECT left(statement, 2) || ' · ' || department AS item, response, count(*) AS n FROM answers
WHERE left(statement, 2) IN ('Q2', 'Q5') GROUP BY ALL ORDER BY item`),
      chart('chart_diverging_stacked_bar', { data: 'by_dept', y: 'item', level: 'response', value: 'n', level_order: LIKERT, neutral: 'Neutral', title: 'Q2 (workload) and Q5 (tools) by department' }),
    ],
    answer: 'Q2 (workload) is genuinely polarized: ≈ 31% disagree and 57% agree with only 11% neutral, although its average (3.3) looks middling; Q6 (decisions communicated) is split three ways. Q3 (feedback) is lukewarm: about half neutral. The negativity on Q2 comes almost entirely from Support (≈ 80% disagree there, versus ≈ 20% elsewhere), and on Q5 (tools) from Engineering (≈ 70% disagree; other departments are positive).',
    why: 'Answers are free text with inconsistent case, spacing and N/A, and departments are spelled several ways, so both need normalizing, and the wide table must be unpivoted. Average scores make a polarized statement look neutral; the diverging bars show the split.',
    dogfood: 'Correct. Chart 4/5: the diverging bars separated polarized from lukewarm; a statement × department heatmap exposed the outliers.',
  },
  {
    id: 'checkout-funnel',
    datasets: ['clickstream'],
    question: 'How do visitors move through the shop in their first few pages, where are the biggest drop-offs, and which landing page leads to purchases most often?',
    charts: ['chart_sankey', 'chart_stacked_bar'],
    steps: [
      sql('flows', `WITH s AS (SELECT session, page, row_number() OVER (PARTITION BY session ORDER BY ts) AS step FROM clickstream),
t AS (SELECT *, lead(page) OVER (PARTITION BY session ORDER BY step) AS next_page FROM s)
SELECT step || ': ' || page AS source, (step + 1) || ': ' || coalesce(next_page, '(left)') AS target, count(*) AS sessions
FROM t WHERE step <= 4 AND page <> '/thank-you' GROUP BY ALL`),
      chart('chart_sankey', { data: 'flows', source: 'source', target: 'target', value: 'sessions', title: 'First four steps of each session' }),
      sql('landing', `SELECT landing, CASE WHEN bought THEN 'purchased' ELSE 'no purchase' END AS outcome, count(*) AS sessions
FROM (SELECT session, arg_min(page, ts) AS landing, bool_or(page = '/thank-you') AS bought FROM clickstream GROUP BY session) GROUP BY ALL`),
      chart('chart_stacked_bar', { data: 'landing', x: 'landing', y: 'sessions', series: 'outcome', normalize: true, sort: 'total', title: 'Sessions by landing page and outcome' }),
    ],
    answer: 'The biggest leak is the /promo/spring landing page: ≈ 72% of those sessions leave immediately and only ≈ 3% buy. /cart → /checkout loses about half (≈ 45% continue, ≈ a third leave), and /checkout → /thank-you completes only ≈ 56%. Sessions landing directly on /product convert best (≈ 12%), then /home (≈ 10%) and /search (≈ 8%).',
    why: 'Page views arrive unordered; sessions must be ordered and turned into step-to-step transitions with a window function, with step-numbered node names so the flow is acyclic. The Sankey shows the flow and leaks at every step; the normalized bars compare conversion by landing page.',
    dogfood: 'Correct. Chart 4/5: the shape of the leaks is clearer in the Sankey than in counts.',
  },
  {
    id: 'revenue-mix',
    datasets: ['orders', 'fx_rates'],
    question: 'In US dollars, what share of 2025 revenue came from each region, and how does the customer-segment mix differ between regions? How did regional revenue evolve over the year?',
    charts: ['chart_marimekko', 'chart_stacked_bar'],
    steps: [
      ORDERS_USD,
      sql('mix', `SELECT region, segment, sum(usd) AS revenue_usd FROM orders_usd GROUP BY ALL`),
      chart('chart_marimekko', { data: 'mix', x: 'region', y: 'segment', value: 'revenue_usd', title: '2025 revenue (USD): region width, segment height' }),
      sql('monthly', `SELECT strftime(placed, '%Y-%m') AS month, region, sum(usd) AS revenue_usd FROM orders_usd GROUP BY ALL ORDER BY month`),
      chart('chart_stacked_bar', { data: 'monthly', x: 'month', y: 'revenue_usd', series: 'region', title: 'Monthly revenue by region (USD)' }),
    ],
    answer: 'In USD, EMEA brings ≈ 40% of revenue, North America ≈ 32%, APAC ≈ 17% and LATAM ≈ 12%, although APAC has about as many orders as North America (≈ 30% each): its orders skew to small Consumer deals. EMEA is dominated by Enterprise (≈ 78%), North America is more balanced with a large SMB share (≈ 36%), APAC has the largest Consumer share, and LATAM is mostly Public sector (≈ 60%). APAC revenue grows strongly through the year (≈ 2.5× from H1 to H2) while other regions are flat. Summing unconverted local amounts would wildly overstate LATAM and APAC.',
    why: 'Amounts are strings in four currencies and three number formats; they must be parsed per locale and converted with the month’s exchange rate (summing raw amounts makes yen-denominated APAC look 150× too big). The Marimekko shows both levels of the mix in one picture.',
    dogfood: 'Correct; avoided the currency trap. Chart 3/5: the Marimekko replaces two tables; the monthly trend was also visible in a table.',
  },
];
