# Portfolio

How does a capture `Portfolio` admit, reject, transition, or write a capture state across slots, entry doors, enabled mode, single-state projection, and unrolled settings?

## Reading

- Each row is one rule: all non-blank condition cells must match for the row to fire.
- Blank condition cells impose no restriction on that column.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered; `out` rows are retired.

## Axes

| column     | part      | from                                                                              |
| ---------- | --------- | --------------------------------------------------------------------------------- |
| from       | condition | Prior `PortfolioSlot` (`unregistered`, `ready`, `pending`, or `observed`)         |
| door       | condition | Invoked `PortfolioDoor` (`place` or `view`)                                       |
| enabled    | condition | `PortfolioOptions.enabled` (`true` or `false`)                                    |
| projection | condition | Target state relation to `PortfolioOptions.state` (`all`, `selected`, or `other`) |
| unrolled   | condition | `PortfolioOptions.unrolled` (`true` or `false`)                                   |
| to         | outcome   | Resulting `PortfolioSlot` (`unregistered`, `ready`, `pending`, or `observed`)     |
| outcome    | outcome   | Operation result (`written`, `accepted`, `unregistered`, `placed`, or `unrolled`) |
| writes     | outcome   | Whether a screenshot file is written to disk (`yes` or `no`)                      |

## Transitions

| id           | from         | door          | enabled | projection      | unrolled | to           | outcome      | writes | why                                                                                           | state | today |
| ------------ | ------------ | ------------- | ------- | --------------- | -------- | ------------ | ------------ | ------ | --------------------------------------------------------------------------------------------- | ----- | ----- |
| portfolio-1  | unregistered | place \| view |         |                 |          | unregistered | unregistered | no     | An unregistered state is refused before admission at both doors.                              | holds |       |
| portfolio-2  | pending      | place \| view |         |                 |          | pending      | placed       | no     | A pending state is refused as already placed at both doors.                                   | holds |       |
| portfolio-3  | observed     | place \| view |         |                 |          | observed     | placed       | no     | An already observed state is refused as already placed at both doors.                         | holds |       |
| portfolio-4  | ready        | view          |         |                 | true     | ready        | unrolled     | no     | An unrolled portfolio refuses view for every ready state before writing or observing.         | holds |       |
| portfolio-5  | ready        | place         | false   |                 |          | observed     | accepted     | no     | A disabled portfolio accepts place, marks the state observed, and writes nothing.             | holds |       |
| portfolio-6  | ready        | view          | false   |                 | false    | observed     | accepted     | no     | A disabled non-unrolled portfolio accepts view, marks the state observed, and writes nothing. | holds |       |
| portfolio-7  | ready        | place         | true    | other           |          | observed     | accepted     | no     | An enabled portfolio skips writing a place state outside its single-state projection.         | holds |       |
| portfolio-8  | ready        | view          | true    | other           | false    | observed     | accepted     | no     | An enabled non-unrolled portfolio skips writing a view state outside its projection.          | holds |       |
| portfolio-9  | ready        | place         | true    | all \| selected |          | observed     | written      | yes    | An enabled portfolio writes a projected place state and marks it observed.                    | holds |       |
| portfolio-10 | ready        | view          | true    | all \| selected | false    | observed     | written      | yes    | An enabled non-unrolled portfolio writes a projected view state and marks it observed.        | holds |       |
