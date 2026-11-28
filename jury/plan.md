# Internal jury — findings and the fixes (radar v6, before the 00:10Z submit)

Jury: deleg_6595b4b9. Three seats reported (evidence auditor, jurist, saboteur); five seats
failed on HTTP 429 (the MiniMax token plan's limit, not the prompt).

## What is right
The auditor re-implemented the model in Python from the sealed snapshot alone and got
bit-for-bit agreement on all 198 rows for every quantity (size curve, age buckets, the logit
and its standard errors, the Brier scores, the 100-refit bootstrap with every band and rank
range). The accounting puts all 758 protocols in six named lanes with none missing or double
counted, the ranks are 1..198 with no gaps, no value rises with the rank, and the browser
recomputes 198/198 values equal to board.json. The saboteur rebuilt the artifact twice
(byte-identical), and confirmed at HEAD b22be02 that all seven gate rows pass, there is no
network access, no protocol is special-cased by name, and the transcript gate passes at 59.1%.

So the numbers are sound. What leaks is the prose around them.

## The fixes
1. [HIGH] dashboard/ totals 66,603 bytes against the dossier's 65,536-byte text cap, so
   index.html enters the dossier as 82 of its 124 lines: the judge never sees the drawer
   markup, the "Already trading" view, the model view or the script tags. Trim the dashboard
   source under the cap.
2. [D1] The check "the peers the model is fitted on" says "128 of 758 protocols record a
   token". 416 record one; 128 have a *priced* one. Make the detail say both, and make the
   check assert the peers are exactly the priced set.
3. [D2] The honesty window uses the all-four-terms model's factor (3.3794) while the errors
   counted are the shipped model's (3.3349): two models presented as one. Use the shipped
   model's own factor.
4. [D3] "Inside the model's own interquartile range — 76% | 76%" is a tautology: both cells
   are forced equal by the definition. Replace it with a real comparison: within a factor of
   two of the market's own value.
5. [D4] "158 early" and the lane "below the floor" (138) name two different sets. Say which
   is which.
6. [D5] The static legend says the value is TVL x size curve x category x growth x age; the
   held-out test dropped category and growth. The page's own model panel says the correct
   three-factor formula, so the page contradicts itself.
7. [D6] The header of lib/model.ts documents the old model (odds as cell shares, a category
   multiple as a shrunk median, an implied formula without the size curve). Rewrite it.
8. [D7] The README says a term ships only if taking it out makes *both* tests worse; the
   code keeps a term unless taking it out helps *either* test. Align the README with the code.
9. [D9] The accounting's left_out_above_floor (20) and left_out_below_floor (138) count
   protocols that are on the board. Rename them for what they are.
10. [D10] The panel "The size curve, and the categories on top of it" renders an empty
    categories table, and the growth column of the buckets table shows "-" for every row.
    Show the size curve and the age buckets, which are what the model keeps.
11. [D11] The drawer's chain prints the multipliers at 3 decimals, so the printed chain never
    multiplies out (off by up to 0.61% on the row's own value). Print enough digits.
12. [minor] The percentiles use floor(q*n), one rank off the labelled percentile. Use the
    nearest-rank convention, and take the true median of the widths.
13. [saboteur] The repository's default branch is "master", which still points at the older
    radar-4, so anyone opening the public repo sees the wrong entry. Point it at main.
14. [saboteur] Two of the six "board's own checks" assert almost nothing: the peers check
    only tests peer_count > 0, and the checksum check only tests the shape of a hash. Add a
    real end-to-end check: the board written to /output is the board in memory.
15. [saboteur] 03-filtered.png still has the detail drawer open, covering the columns and the
    counter. Re-shoot it with the drawer closed.

## Not fixed, on purpose
- The prior sweep is not in the repository, so "the priors were chosen on the held-out test"
  cannot be checked from the entry. The auditor confirmed it externally (5 is the smallest
  prior that beats the baseline on both the miss and the order; 22 also satisfies the rule for
  the bucket prior, so "the smallest" is not true of it). The wording is softened instead.
- The model itself is not in the dossier: the scorer reads dashboard/ and screenshots/ only.
  Nothing to do about it; the model view carries the argument instead.
