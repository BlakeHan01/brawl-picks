# How Brawl Picks scores brawlers

This is the full method behind the tier and the "points" on the site, with the formulas, the
evidence that they work, and what they don't do. Code: `scripts/fetch-data.mjs` (`brawlerRows`,
`fitModel`, `scoreRows`), validation: `scripts/score-lab.mjs`.

## 1. What a "point" is

A **point** is one percentage point of win rate. The site's number for a brawler on a map is our
estimate of how often good players win with it there, compared with an average brawler (50%):

> **+5.9 points** = good players win about 55.9% of games with it on this map, where an average
> brawler would win 50%. Out of 100 games, roughly 6 more wins than average.

The tiers are fixed cut-offs on that number, the same on every map:

| Tier | Points above average | Share of listed brawlers (top 40 per map, Ranked maps, live Nov 22 2026) |
|---|---|---|
| S | +5.5 or more | 3% (0 to 4 per map; 9 of 26 maps have none) |
| A | +3.5 to +5.5 | 9% |
| B | +1.5 to +3.5 | 22% |
| C | 0 to +1.5 | 28% |
| D | below 0 | 37% |

The cut-offs are fixed so a tier means the same thing everywhere: a map with no S simply has no
standout pick.

Only each map's top 40 are listed; across *all* brawlers most of the long tail is D.

## 2. The games

Ranked games from the official Brawl Stars API in which **every one of the six players is
Legendary or higher** (rank 16+), from the last 14 days. We find them by reading the battle logs of
the top players in 8 regions and crawling up to 3,000 Legendary+ players met in their games.
Special-event maps without Ranked use games where every brawler has 750+ trophies. Draws,
friendly games and Showdown are excluded (bot-filled lobbies can't meet the all-Legendary bar); each game is counted once.

## 3. Correcting for skill (selection bias)

The players whose logs we read are strong: their side wins about 52% of Legendary+ games (median map, Nov 22 2026). A raw win rate
would flatter whatever they pick. So each appearance is compared with **how often its side usually
wins on that map**:

```
p  = share of games won by the sampled player's side on this map (about 0.52)
excess wins = (wins on the sampled side - games on that side * p)
            + (wins on the other side - games on that side * (1 - p))
```

This is a coarse skill correction: it removes the average advantage of the sampled side, not each
individual player's skill (see Limitations).

## 4. Correcting for luck (small samples): two-level empirical Bayes

A brawler with 30 games and 20 wins hasn't proven a 67% win rate. We use **empirical-Bayes
shrinkage** (Efron & Morris 1975; Brown 2008), the standard way to estimate many rates from
unequal sample sizes: each estimate is pulled toward a starting value, more strongly when there are
fewer games. The starting value has two levels (partial pooling, as in Carpenter's Stan case
study): what we know about **this brawler on every map**, and its **presence on this map**.

```
x      = log(pick share + ban share) - that map's median, capped at +/-2
u      = the brawler's strength on all the other maps (its average result after the line, shrunk)
prior  = 0.5 + intercept + slope * x + u
score  = (0.5 * g + excess + K * prior) / (g + K)
points = 100 * (score - 0.5)
```

- `g` = the brawler's games on the map.
- `slope`, `intercept`: a game-weighted line through every brawler-map pair. Good players pick or
  ban strong brawlers more, so presence carries a little information. The intercept is needed:
  most games are on popular brawlers and the game-weighted average brawler is exactly 50%, so the
  line crosses 50% above x = 0. On trophy maps there are no bans and the fitted slope is clamped
  at 0 (it can't go negative).
- `u`: each brawler's results on the **other** maps of the family (this map is left out, so its games
  aren't counted twice), averaged with weights that favour maps with more games, then shrunk toward 0 by how much brawlers really differ (spread fitted from the data;
  2.8 points on Ranked maps, Nov 22 2026). A brawler strong everywhere starts higher on a map where it has
  few games, instead of starting at the map average.
- `K` = how many games the starting value is "worth": `0.25 / tau^2`, where `tau^2` is how much a
  brawler's strength on one map varies around its starting value. With `u` in the starting value
  that's less, so K is larger (320 games on Ranked maps, Nov 22 2026; capped 40-600).
- Both spreads are fitted by **maximum likelihood** (normal approximation, coin-flip noise `0.25/g`),
  alternating between the two levels until they settle. Everything is refitted on every update,
  separately for Ranked maps and trophy maps.

Reading it (K = 310): with 1,000 games the brawler's own results on the map have 76% of the say;
with 100 games the starting value has 76%. Brawlers under 10 games are not shown, and the site flags
under 200 games as a rough guide.

## 5. Evidence that it works (held-out test, reviewed)

`scripts/score-lab.mjs` runs the **production code** (`brawlerRows`, `fitModel`, `scoreRows`)
**forward in time**: for each day D, fit on the 14 days before D only (the site's window), then
test on D. Legendary+
Ranked maps with 40+ training games and 100+ test games. Two measures:

- **Miss**: typical distance, in points, between the estimate and the brawler's true win rate on
  the test day. Coin-flip noise is the same for every method and is removed (subtract `y(1-y) g/(g-1)`
  per brawler from the squared error; unbiased if the noise is pure coin flips. It is a bit
  larger (dispersion 1.24, section 6), so absolute misses read slightly high; comparisons stay fair).
  Lower is better.
- **Top 5**: skill-adjusted win rate (section 3) on the test day of each map's top 5. Higher is better.

Days are weighted by test games; differences are paired against the site, +/- one standard error
across days. That is about 16.5 effective test days; training windows overlap, so treat the
standard errors as somewhat optimistic.

Real data, re-run Dec 6 2026: test days Nov 18 - Dec 6 (19 days, 13-24 Ranked maps a day,
1,756,366 test games). The first run (Nov 22) had only 5 test days and trained on 3-8 days, so its
misses were larger for every method; its conclusions on accuracy held, and the extra days settled
the top-5 question.

| Method | Miss (points) | vs site | Top 5 | vs site |
|---|---|---|---|---|
| **Site: two-level, presence prior** | **2.03** | | 55.0% | |
| Two-level, no presence | 2.08 | +0.04 +/- 0.01 | 55.2% | +0.21 +/- 0.04 |
| One level (the site until Nov 22) | 2.10 | +0.07 +/- 0.01 | 54.9% | -0.13 +/- 0.03 |
| Two-level, a quarter of the fitted K | 2.15 | +0.12 +/- 0.06 | 55.3% | +0.27 +/- 0.05 |
| One level, shrink toward 50% | 2.16 | +0.12 +/- 0.02 | 55.2% | +0.16 +/- 0.05 |
| One level, before the intercept fix | 2.15 | +0.12 +/- 0.02 | 55.1% | +0.11 +/- 0.04 |
| Fixed: 40 games toward 50% | 2.23 | +0.20 +/- 0.07 | 55.6% | +0.57 +/- 0.08 |
| Raw win rate (10+ games) | 2.52 | +0.48 +/- 0.24 | 55.8% | +0.75 +/- 0.20 |
| Teammate-adjusted (RAPM, ridge 50) | n/a | | 55.2% | +0.22 +/- 0.08 |
| Most picked | n/a | | 51.3% | -3.70 +/- 0.13 |

What this shows:

- **Points**: the site's estimate misses a brawler's true win rate by 2.0 points, against 2.5 for
  raw win rates (19% smaller). It has the lowest miss of every method tested, on at least 18 of 19
  days against each, and on all 19 against the one-level model it replaced.
- **Top 5: a real trade-off.** With 19 days the top-5 differences are now clear, and on Ranked maps
  they point the other way: methods that pull *less* toward the starting guess pick slightly
  better top 5s (raw win rate +0.75 +/- 0.20, 40 games +0.57 +/- 0.08, dropping presence
  +0.21 +/- 0.04), while getting the points themselves less right. A likely reason: the model
  assumes true strengths spread like a bell curve, but a few brawlers on a map are genuinely far
  above the rest, and pulling them toward the middle costs the top of the list a little. No variant
  wins on both measures, so the site keeps the method with the most accurate points. A heavier-tailed
  model that could do both is future work.
- **Teammate adjustment** (RAPM: each team's skill-adjusted result split across its three members
  by ridge regression, as in basketball plus-minus; Sill 2010): +0.22 +/- 0.08 on the top-5 test,
  no calibrated rate, so it isn't used.
- **Trophy-game maps** (50 of 76 maps; `TEST_MIN=40 node scripts/score-lab.mjs t`): 1-29 maps a
  day have enough games (373,086 test games). Here the site wins on **both** measures: miss 2.22
  vs 2.73 one-level and 4.98 raw (better than one-level on 15 of 19 days), and top 5 57.9% vs
  56.3% one-level and 56.3% raw. Rarely played event maps still can't be tested. (No map currently
  uses the mixed Ranked + trophy basis.)

Reviews (Nov 22 2026). Both were done by AI reviewers working in this project, not by an outside
statistician; this document, the code and `score-lab.mjs` are public so anyone can check them.

1. A first review found that the fitted line's intercept was dropped (priors ~2.7 points too
   high, worst for brawlers with few games), that the lab didn't run the production code, and that
   the earlier table pooled splits that trained on a single day. All fixed; a second pass checked
   the numbers against the lab output. Effect on the live site (864 Ranked brawler-map pairs): 477
   kept their tier, 384 moved down, 3 moved up; brawlers under 200 games moved most.
2. A second, cold-start review compared the method with the literature (beta-binomial and
   hierarchical partial pooling, player-effect models, Dota 2 skill-confounding studies). It judged
   the method sound with caveats: player-effect and matchup models need per-player game data that
   the day files don't keep. It proposed the cross-map brawler level and maximum-likelihood
   variances, which beat the one-level model on every Ranked test day and are now the site's method.
   A follow-up check of the implementation found that a map's own games were also inside its
   brawler's cross-map strength, which made K and the uncertainty look better than they are; the
   strength now leaves the scored map out (K went from ~380 to ~310, accuracy unchanged).

## 6. Limitations (what this does not do)

- **Individual skill**: we remove the sampled side's average edge, not each player's skill. Players
  who are better with a particular brawler pick it more (a known confounder, e.g. in Dota 2
  studies); our estimate can still credit some of that to the brawler. The held-out test can't
  detect this, because training and test days share the same players.
- **Opponents and matchups** are averaged over, not modelled.
- **Uncertainty**: the site shows the game count as the confidence signal. As a rough guide the
  standard error of a score is `50 / sqrt(g + K)` points (+/-1.4 at 1,000 games with K = 310,
  +/-2.5 at 100). That ignores uncertainty in K and the prior, and the same players repeat a
  brawler: results on odd vs even days vary 1.24x as much as coin flips alone would (an upper
  bound, as real day-to-day change adds to it), so true uncertainty is somewhat larger.
- **Time**: the 14-day window treats every day the same; balance changes reset a brawler's games
  to after the change, and with under 3 fresh days it is hidden (see README).

## References

- Efron, B. & Morris, C. (1975). Data analysis using Stein's estimator and its generalizations. JASA.
- Brown, L. D. (2008). In-season prediction of batting averages: a field test of empirical Bayes and
  Bayes methodologies. Annals of Applied Statistics. https://arxiv.org/abs/0803.3697
- Sill, J. (2010). Improved NBA adjusted +/- using regularization and out-of-sample testing.
  MIT Sloan Sports Analytics Conference.
- Rosenbaum, D. (2004). Measuring how NBA players help their teams win.
- Carpenter, B. Hierarchical partial pooling for repeated binary trials (Stan case study).
  https://mc-stan.org/users/documentation/case-studies/pool-binary-trials.html
- Validating Dota 2 hero win rates with instrumental variables (TU Delft, skill confounding).
  https://repository.tudelft.nl/record/uuid:c04d0f4b-14fc-4d65-9756-0cf3abec54c9
