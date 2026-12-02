# Journal

How does a browser `Journal` transition between `idle` and `active`, wrap or restore `console`, record steps, and manage its step and output buffers?

## Reading

- Each row is one rule: all non-blank condition cells must match for the row to fire.
- Blank condition cells impose no restriction on that column.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.
- `owed <unit>` rows record target behavior not yet delivered; `out` rows are retired.

## Axes

| column   | part      | from                                                                |
| -------- | --------- | ------------------------------------------------------------------- |
| from     | condition | Prior `JournalPhase` (`idle` or `active`)                           |
| event    | condition | Invoked `JournalEvent` (`start`, `record`, or `stop`)               |
| to       | outcome   | Resulting `JournalPhase` (`idle` or `active`)                       |
| recorded | outcome   | Whether `record` appended a step (`yes` or `no`)                    |
| wrapped  | outcome   | Whether `console` channels remain intercepted (`yes` or `no`)       |
| buffers  | outcome   | Effect on `steps` and `output` (`cleared`, `appended`, `preserved`) |

## Transitions

| id        | from   | event  | to     | recorded | wrapped | buffers   | why                                                                                       | state | today |
| --------- | ------ | ------ | ------ | -------- | ------- | --------- | ----------------------------------------------------------------------------------------- | ----- | ----- |
| journal-1 | idle   | start  | active | no       | yes     | cleared   | Starting an idle journal clears buffers, wraps console channels, and becomes active.      | holds |       |
| journal-2 | active | start  | active | no       | yes     | cleared   | Restarting an active journal clears buffers without double-wrapping console channels.     | holds |       |
| journal-3 | idle   | record | idle   | no       | no      | preserved | Recording while idle ignores the step and leaves buffers and console untouched.           | holds |       |
| journal-4 | active | record | active | yes      | yes     | appended  | Recording while active appends a frozen step while console stays wrapped.                 | holds |       |
| journal-5 | idle   | stop   | idle   | no       | no      | preserved | Stopping an idle journal leaves buffers and console untouched as a no-op.                 | holds |       |
| journal-6 | active | stop   | idle   | no       | no      | preserved | Stopping an active journal restores console channels, drops listeners, and keeps entries. | holds |       |
