# Progress

How do `ProgressReporter` manage its lifecycle and `computeProgressRun` / `renderProgress` classify run statuses, failure bail relations, and failure labels?

## Reading

- Each row is one rule: all non-blank condition cells must match for the row to fire.
- Blank condition cells impose no restriction on that column.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered; `out` rows are retired.

## Axes

| column         | part      | from                                                                                        |
| -------------- | --------- | ------------------------------------------------------------------------------------------- |
| surface        | condition | Component slice (`reporter`, `run`, `failure`, or `label`)                                  |
| from           | condition | Prior `ProgressReporterPhase` (`idle`, `suppressed`, or `active`)                           |
| event          | condition | `ProgressReporterEvent` (`open`, `queue`, or `report`)                                      |
| destination    | condition | Progress file destination state at initialization (`absent`, `primary`, or `duplicate`)     |
| initialized    | condition | Whether the process stream includes an `init` event (`true` or `false`)                     |
| ended          | condition | Run end status (`live` when no `end` line exists, or `passed`, `interrupted`, `failed`)     |
| first          | condition | Whether this failure is earliest (`order === 0`) (`true` or `false`)                        |
| budgeted       | condition | Whether `order < init.bail` (`true` or `false`)                                             |
| trigger        | condition | Whether `init.bail > 0` and this is the first failed case (`true` or `false`)               |
| cancelled      | condition | Whether the run recorded a `cancel` line (`true` or `false`)                                |
| prior          | condition | Whether the failure occurred before `cancel` and ended by `cancel.wall` (`true` or `false`) |
| relation       | condition | `ProgressRelation` passed to `renderProgress` (`first`, `later`, or `bail`)                 |
| to             | outcome   | Next `ProgressReporterPhase` (`idle`, `suppressed`, or `active`)                            |
| writes         | outcome   | Whether a file line is appended (`yes` or `no`)                                             |
| status         | outcome   | Computed `ProgressRun.state` or `absent` when no `init` exists                              |
| classification | outcome   | Computed `ProgressFailure.relation` (`first`, `later`, or `bail`)                           |
| label          | outcome   | Rendered failure heading prefix (`FIRST`, `FAILED`, or `AFTER-BAIL`)                        |

## Reporter lifecycle

| id          | surface  | from       | event  | destination | to         | writes | why                                                                                                    | state | today |
| ----------- | -------- | ---------- | ------ | ----------- | ---------- | ------ | ------------------------------------------------------------------------------------------------------ | ----- | ----- |
| progress-1  | reporter | idle       | open   | absent      | active     | no     | Opening an idle reporter without a progress destination transitions to active and writes no file.      | holds |       |
| progress-2  | reporter | idle       | open   | primary     | active     | yes    | Opening an idle reporter for a primary destination transitions to active and writes `init`.            | holds |       |
| progress-3  | reporter | idle       | open   | duplicate   | suppressed | no     | Opening an idle reporter for a duplicate destination transitions to suppressed and writes nothing.     | holds |       |
| progress-4  | reporter | idle       | queue  |             | idle       | no     | Queueing a module while idle registers no cancel hook and stays idle.                                  | holds |       |
| progress-5  | reporter | idle       | report |             | idle       | no     | Reporting run events while idle writes nothing and stays idle.                                         | holds |       |
| progress-6  | reporter | suppressed | open   | absent      | active     | no     | Opening a suppressed reporter without a progress destination transitions to active and writes no file. | holds |       |
| progress-7  | reporter | suppressed | open   | primary     | active     | yes    | Opening a suppressed reporter for a primary destination transitions to active and writes `init`.       | holds |       |
| progress-8  | reporter | suppressed | open   | duplicate   | suppressed | no     | Opening a suppressed reporter for a duplicate destination keeps it suppressed and writes nothing.      | holds |       |
| progress-9  | reporter | suppressed | queue  |             | suppressed | no     | Queueing a module while suppressed registers no cancel hook and stays suppressed.                      | holds |       |
| progress-10 | reporter | suppressed | report |             | suppressed | no     | Reporting run events while suppressed writes nothing and stays suppressed.                             | holds |       |
| progress-11 | reporter | active     | open   | absent      | active     | no     | Opening an active reporter without a progress destination remains active and writes no file.           | holds |       |
| progress-12 | reporter | active     | open   | primary     | active     | yes    | Opening an active reporter for a primary destination remains active and writes `init`.                 | holds |       |
| progress-13 | reporter | active     | open   | duplicate   | suppressed | no     | Opening an active reporter for a duplicate destination transitions to suppressed and writes nothing.   | holds |       |
| progress-14 | reporter | active     | queue  |             | active     | no     | Queueing a module while active registers the cancel listener without appending a line.                 | holds |       |
| progress-15 | reporter | active     | report |             | active     | yes    | Reporting run events while active appends the JSON line and remains active.                            | holds |       |

## Run status

| id          | surface | initialized | ended       | status      | why                                                                               | state | today |
| ----------- | ------- | ----------- | ----------- | ----------- | --------------------------------------------------------------------------------- | ----- | ----- |
| progress-16 | run     | false       |             | absent      | A stream without an `init` line computes no run and returns absent (`undefined`). | holds |       |
| progress-17 | run     | true        | live        | live        | An initialized stream without an `end` line reports `live`.                       | holds |       |
| progress-18 | run     | true        | passed      | passed      | An initialized stream ending with `passed` reports `passed`.                      | holds |       |
| progress-19 | run     | true        | interrupted | interrupted | An initialized stream ending with `interrupted` reports `interrupted`.            | holds |       |
| progress-20 | run     | true        | failed      | failed      | An initialized stream ending with `failed` reports `failed`.                      | holds |       |

## Failure classification

| id          | surface | first | budgeted | trigger | cancelled | prior | classification | why                                                                                              | state | today |
| ----------- | ------- | ----- | -------- | ------- | --------- | ----- | -------------- | ------------------------------------------------------------------------------------------------ | ----- | ----- |
| progress-21 | failure | true  |          |         |           |       | first          | The earliest failure in a run always receives relation `first`.                                  | holds |       |
| progress-22 | failure | false | true     |         |           |       | later          | A subsequent failure within the bail count is classified `later` rather than `bail`.             | holds |       |
| progress-23 | failure | false | false    | true    |           |       | later          | Under bail, the first failed case that triggers bail stays `later` even after collection errors. | holds |       |
| progress-24 | failure | false | false    | false   | false     |       | later          | A subsequent failure in an uncancelled run is classified `later`.                                | holds |       |
| progress-25 | failure | false | false    | false   | true      | true  | later          | A subsequent failure recorded and completed by the cancel wall clock is classified `later`.      | holds |       |
| progress-26 | failure | false | false    | false   | true      | false | bail           | A subsequent failure arriving or finishing after bail cancellation is classified `bail`.         | holds |       |

## Failure label

| id          | surface | relation | label      | why                                                       | state | today |
| ----------- | ------- | -------- | ---------- | --------------------------------------------------------- | ----- | ----- |
| progress-27 | label   | first    | FIRST      | `renderProgress` prints `FIRST` for `first` failures.     | holds |       |
| progress-28 | label   | later    | FAILED     | `renderProgress` prints `FAILED` for `later` failures.    | holds |       |
| progress-29 | label   | bail     | AFTER-BAIL | `renderProgress` prints `AFTER-BAIL` for `bail` failures. | holds |       |
