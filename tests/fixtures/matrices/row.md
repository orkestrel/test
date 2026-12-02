# Row

How does `buildMatrixRow` validate row keywords, units, outcomes, `today` overrides, qualification effects, and `why` rationales?

## Reading

- Each row is one rule: all non-blank condition cells must match for the row to fire.
- Blank condition cells impose no restriction on that column.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered; `out` rows are retired.

## Axes

| column    | part      | from                                                                                             |
| --------- | --------- | ------------------------------------------------------------------------------------------------ |
| keyword   | condition | Parsed `MatrixState` keyword (`holds`, `owed`, `out`, or `other` when unrecognized)              |
| unit      | condition | Whether a non-empty `unit` token follows `keyword` (`true` or `false`)                           |
| outcomes  | condition | Count of declared outcome cells parsed on the row (`0`, `1`, or `2`)                             |
| fallback  | condition | Relation between `today` and concluded outcomes (`absent`, `distinct`, or `equal`)               |
| effect    | condition | Whether a valid `effect` cell is present (`true` or `false`)                                     |
| scope     | condition | Whether `scope` is non-empty (`true` or `false`)                                                 |
| message   | condition | Whether `message` is non-empty (`true` or `false`)                                               |
| rationale | condition | Whether `why` is non-empty (`true` or `false`)                                                   |
| valid     | outcome   | Whether `buildMatrixRow` returns zero findings (`yes` or `no`)                                   |
| fault     | outcome   | First `MatrixFinding.rule` emitted, or `clean` when valid (`clean`, `outcome`, `state`, `today`) |

## Rules

| id     | keyword      | unit  | outcomes | fallback           | effect | scope | message | rationale | valid | fault   | why                                                                                                   | state | today |
| ------ | ------------ | ----- | -------- | ------------------ | ------ | ----- | ------- | --------- | ----- | ------- | ----------------------------------------------------------------------------------------------------- | ----- | ----- |
| row-1  |              |       | 0        |                    | false  |       |         |           | no    | outcome | A row with zero outcome cells and no effect concludes nothing and emits an `outcome` fault first.     | holds |       |
| row-2  | other        |       | >= 1     |                    |        |       |         |           | no    | state   | An unrecognized row keyword fails the `state` rule when outcomes are present.                         | holds |       |
| row-3  | other        |       | 0        |                    | true   |       |         |           | no    | state   | An unrecognized row keyword fails the `state` rule when an effect is present.                         | holds |       |
| row-4  | holds \| out | true  | >= 1     |                    |        |       |         |           | no    | state   | A `holds` or `out` row carrying a unit token fails the `state` rule when outcomes are present.        | holds |       |
| row-5  | holds \| out | true  | 0        |                    | true   |       |         |           | no    | state   | A `holds` or `out` row carrying a unit token fails the `state` rule when an effect is present.        | holds |       |
| row-6  | owed         | false | >= 1     |                    |        |       |         |           | no    | state   | An `owed` row omitting its owning unit fails the `state` rule when outcomes are present.              | holds |       |
| row-7  | owed         | false | 0        |                    | true   |       |         |           | no    | state   | An `owed` row omitting its owning unit fails the `state` rule when an effect is present.              | holds |       |
| row-8  | holds \| out | false | >= 1     |                    |        |       |         | false     | no    | state   | A `holds` or `out` row without a `why` rationale fails the `state` rule when outcomes exist.          | holds |       |
| row-9  | holds \| out | false | 0        |                    | true   |       |         | false     | no    | state   | A `holds` or `out` row without a `why` rationale fails the `state` rule when an effect exists.        | holds |       |
| row-10 | owed         | true  | >= 1     |                    |        |       |         | false     | no    | state   | An `owed` row without a `why` rationale fails the `state` rule when outcomes exist.                   | holds |       |
| row-11 | owed         | true  | 0        |                    | true   |       |         | false     | no    | state   | An `owed` row without a `why` rationale fails the `state` rule when an effect exists.                 | holds |       |
| row-12 | holds \| out | false | >= 1     | distinct \| equal  |        |       |         | true      | no    | today   | A `holds` or `out` row supplying a `today` value fails the `today` rule when outcomes exist.          | holds |       |
| row-13 | holds \| out | false | 0        | distinct \| equal  | true   |       |         | true      | no    | today   | A `holds` or `out` row supplying a `today` value fails the `today` rule when an effect exists.        | holds |       |
| row-14 | owed         | true  | 0        |                    | true   |       |         | true      | no    | today   | An `owed` row with zero outcomes fails the `today` rule even when an effect is present.               | holds |       |
| row-15 | owed         | true  | >= 2     |                    |        |       |         | true      | no    | today   | An `owed` row concluding multiple outcomes fails the `today` rule.                                    | holds |       |
| row-16 | owed         | true  | 1        | equal              |        |       | false   | true      | no    | today   | An `owed` row repeating its outcome in `today` without a `message` fails the `today` rule.            | holds |       |
| row-17 | holds \| out | false | >= 1     | absent             | true   | false |         | true      | no    | outcome | A `holds` or `out` effect row missing `scope` fails the `outcome` rule when outcomes exist.           | holds |       |
| row-18 | holds \| out | false | 0        | absent             | true   | false |         | true      | no    | outcome | A `holds` or `out` effect row missing `scope` fails the `outcome` rule with zero outcomes.            | holds |       |
| row-19 | holds \| out | false | >= 1     | absent             | true   | true  | false   | true      | no    | outcome | A `holds` or `out` effect row missing `message` fails the `outcome` rule when outcomes exist.         | holds |       |
| row-20 | holds \| out | false | 0        | absent             | true   | true  | false   | true      | no    | outcome | A `holds` or `out` effect row missing `message` fails the `outcome` rule with zero outcomes.          | holds |       |
| row-21 | owed         | true  | 1        | absent \| distinct | true   | false |         | true      | no    | outcome | An `owed` effect row missing `scope` fails the `outcome` rule.                                        | holds |       |
| row-22 | owed         | true  | 1        | absent \| distinct | true   | true  | false   | true      | no    | outcome | An `owed` effect row missing `message` fails the `outcome` rule.                                      | holds |       |
| row-23 | owed         | true  | 1        | equal              | true   | false | true    | true      | no    | outcome | An `owed` effect row with equal `today` and `message` but missing `scope` fails `outcome`.            | holds |       |
| row-24 | holds \| out | false | >= 1     | absent             | false  |       |         | true      | yes   | clean   | A `holds` or `out` row with at least one outcome, no `today`, no effect, and `why` is valid.          | holds |       |
| row-25 | holds \| out | false | >= 1     | absent             | true   | true  | true    | true      | yes   | clean   | A `holds` or `out` row with outcomes, a complete effect, and `why` is valid.                          | holds |       |
| row-26 | holds \| out | false | 0        | absent             | true   | true  | true    | true      | yes   | clean   | A `holds` or `out` row with zero outcomes, a complete effect, and `why` is valid.                     | holds |       |
| row-27 | owed         | true  | 1        | absent \| distinct | false  |       |         | true      | yes   | clean   | An `owed` row with unit, one outcome, blank or distinct `today`, and `why` is valid.                  | holds |       |
| row-28 | owed         | true  | 1        | absent \| distinct | true   | true  | true    | true      | yes   | clean   | An `owed` row with unit, one outcome, blank or distinct `today`, complete effect, and `why` is valid. | holds |       |
| row-29 | owed         | true  | 1        | equal              | false  |       | true    | true      | yes   | clean   | An `owed` row repeating its outcome in `today` is valid when `message` explains the gap.              | holds |       |
| row-30 | owed         | true  | 1        | equal              | true   | true  | true    | true      | yes   | clean   | An `owed` effect row repeating its outcome in `today` is valid when `scope` and `message` exist.      | holds |       |
