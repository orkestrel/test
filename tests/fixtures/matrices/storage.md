# WebStorage

How does an inert `WebStorage` admit, deny, or exhaust operations across read permissions, write permissions, quota states, and storage methods?

## Reading

- Each row is one rule: all non-blank condition cells must match for the row to fire.
- Blank condition cells impose no restriction on that column.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered; `out` rows are retired.

## Axes

| column    | part      | from                                                                                                |
| --------- | --------- | --------------------------------------------------------------------------------------------------- |
| reads     | condition | Whether read operations are permitted (`true` or `false`)                                           |
| writes    | condition | Whether write operations are permitted (`true` or `false`)                                          |
| quota     | condition | Prior `StorageQuota` (`unbounded`, `available`, or `exhausted`)                                     |
| operation | condition | Invoked `StorageOperation` (`length`, `getItem`, `key`, `setItem`, `removeItem`, `clear`, `permit`) |
| outcome   | outcome   | Operation outcome (`allowed`, `denied`, or `overflow`)                                              |
| remaining | outcome   | Quota state after the operation (`unbounded`, `available`, `exhausted`, or `decremented`)           |

## Rules

| id         | reads | writes | quota     | operation                      | outcome  | remaining   | why                                                                                      | state | today |
| ---------- | ----- | ------ | --------- | ------------------------------ | -------- | ----------- | ---------------------------------------------------------------------------------------- | ----- | ----- |
| storage-1  |       |        | unbounded | permit                         | allowed  | unbounded   | Granting permissions leaves an unbounded quota unbounded.                                | holds |       |
| storage-2  |       |        | available | permit                         | allowed  | available   | Granting permissions replenishes no room and keeps available quota unchanged.            | holds |       |
| storage-3  |       |        | exhausted | permit                         | allowed  | exhausted   | Granting permissions replenishes no room and leaves an exhausted quota exhausted.        | holds |       |
| storage-4  | false |        | unbounded | length \| getItem \| key       | denied   | unbounded   | Withheld reads deny read operations with SecurityError while quota remains unbounded.    | holds |       |
| storage-5  | false |        | available | length \| getItem \| key       | denied   | available   | Withheld reads deny read operations with SecurityError while quota remains available.    | holds |       |
| storage-6  | false |        | exhausted | length \| getItem \| key       | denied   | exhausted   | Withheld reads deny read operations with SecurityError while quota remains exhausted.    | holds |       |
| storage-7  | true  |        | unbounded | length \| getItem \| key       | allowed  | unbounded   | Permitted reads answer with stored values while quota remains unbounded.                 | holds |       |
| storage-8  | true  |        | available | length \| getItem \| key       | allowed  | available   | Permitted reads answer with stored values while quota remains available.                 | holds |       |
| storage-9  | true  |        | exhausted | length \| getItem \| key       | allowed  | exhausted   | Permitted reads answer with stored values while quota remains exhausted.                 | holds |       |
| storage-10 |       | false  | unbounded | setItem \| removeItem \| clear | denied   | unbounded   | Withheld writes deny mutating operations with SecurityError while quota stays unbounded. | holds |       |
| storage-11 |       | false  | available | setItem \| removeItem \| clear | denied   | available   | Withheld writes deny mutating operations with SecurityError while quota stays available. | holds |       |
| storage-12 |       | false  | exhausted | setItem \| removeItem \| clear | denied   | exhausted   | Withheld writes deny mutating operations with SecurityError while quota stays exhausted. | holds |       |
| storage-13 |       | true   | unbounded | removeItem \| clear            | allowed  | unbounded   | Permitted removeItem and clear consume no quota when unbounded.                          | holds |       |
| storage-14 |       | true   | available | removeItem \| clear            | allowed  | available   | Permitted removeItem and clear consume no quota when available.                          | holds |       |
| storage-15 |       | true   | exhausted | removeItem \| clear            | allowed  | exhausted   | Permitted removeItem and clear succeed without consuming quota even when exhausted.      | holds |       |
| storage-16 |       | true   | unbounded | setItem                        | allowed  | unbounded   | Permitted setItem writes without quota limits when quota is unbounded.                   | holds |       |
| storage-17 |       | true   | available | setItem                        | allowed  | decremented | Permitted setItem writes and consumes one unit of available quota.                       | holds |       |
| storage-18 |       | true   | exhausted | setItem                        | overflow | exhausted   | Permitted setItem throws QuotaExceededError when zero quota room remains.                | holds |       |
