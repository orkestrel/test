/**
 * Names the interactive ARIA roles a bare accessible name is searched across.
 *
 * @remarks
 * A person names a control, not a role, so the one-argument resolver searches every role a control
 * can compute. The two-argument form searches exactly the role it is given, which is how a name
 * shared by a tab and its panel is disambiguated.
 */
export const ACCESSIBLE_ROLES: readonly string[] = Object.freeze([
	'button',
	'checkbox',
	'combobox',
	'link',
	'listbox',
	'menuitem',
	'option',
	'radio',
	'searchbox',
	'slider',
	'spinbutton',
	'switch',
	'tab',
	'tabpanel',
	'textbox',
	'treeitem',
])

/**
 * Names the roles whose accessible name is the text a reader can see inside them.
 *
 * @remarks
 * `readName` reads an element in this list from its own rendered text, after every `aria-hidden`,
 * unrendered, or nested {@link COLLECTION_ROLES} subtree is dropped, and falls through to `title`
 * for every other role. Each member is a role ARIA 1.2 names from content; `listitem` is named by
 * its author alone.
 */
export const CONTENT_ROLES: readonly string[] = Object.freeze([
	'button',
	'cell',
	'checkbox',
	'columnheader',
	'gridcell',
	'heading',
	'link',
	'menuitem',
	'menuitemcheckbox',
	'menuitemradio',
	'option',
	'radio',
	'row',
	'rowheader',
	'switch',
	'tab',
	'tooltip',
	'treeitem',
])

/**
 * Names the roles whose items carry names of their own, so a name read from content leaves their
 * words out.
 *
 * @remarks
 * `readName` passes this list to `readText` at its content step alone, so a nested collection such
 * as an open `menu` inside a `cell` or a nested `group` inside a `treeitem` contributes no words to
 * the enclosing element's name. The `aria-labelledby` step and the label step omit this list and
 * keep their reading.
 */
export const COLLECTION_ROLES: readonly string[] = Object.freeze([
	'grid',
	'group',
	'listbox',
	'menu',
	'menubar',
	'radiogroup',
	'tablist',
	'tree',
	'treegrid',
])

/**
 * Names the role each `input` type carries.
 *
 * @remarks
 * Membership is the contract. The map answers for `button`, `checkbox`, `email`, `number`,
 * `password`, `radio`, `range`, `reset`, `search`, `submit`, `tel`, `text`, and `url`. A type the
 * map omits — `color`, `date`, `file`, `hidden`, and the rest — exposes no role of its own, so
 * `readRole` returns `undefined` for it and `describeTree` writes no line for it.
 */
export const FIELD_ROLES: Readonly<Record<string, string>> = Object.freeze({
	button: 'button',
	checkbox: 'checkbox',
	email: 'textbox',
	number: 'spinbutton',
	password: 'textbox',
	radio: 'radio',
	range: 'slider',
	reset: 'button',
	search: 'searchbox',
	submit: 'button',
	tel: 'textbox',
	text: 'textbox',
	url: 'textbox',
})

/**
 * Names what sequential keyboard navigation can reach, before disabled and unrendered elements go.
 *
 * @remarks
 * `describeFocus` queries this selector and then drops what a browser drops: an element the
 * accessibility tree does not present, a disabled control, and one removed from the sequence by
 * `tabindex="-1"`. `traverseAccessible` counts the same population to bound its walk, so this is
 * the one list either one reads.
 */
export const FOCUSABLE_SELECTOR =
	'a[href], area[href], button, input, select, summary, textarea, [tabindex]'

/** Names the native input types whose editable segments share one focused element. */
export const SEGMENTED_INPUT_TYPES: readonly string[] = Object.freeze([
	'date',
	'time',
	'datetime-local',
	'month',
	'week',
])

/**
 * Bounds consecutive focus landings and the Tab presses budgeted per segmented input.
 *
 * @remarks
 * Chromium measured nine landings on a datetime-local input with step="0.001": year, month,
 * day, hour, minute, second, millisecond, and meridiem segments, plus the picker indicator.
 * The budget covers those landings with one spare press per input.
 */
export const FOCUS_SEGMENT_LIMIT = 10

/**
 * Names the role a `th` carries for the header axis its `scope` names.
 *
 * @remarks
 * A header cell heads a column or a row, and this map answers for the `col` and `row` scopes that
 * say which. A `th` declaring no scope keeps {@link IMPLICIT_ROLES}' `columnheader` rather than the
 * ARIA computation that infers the axis from the table's shape.
 */
export const HEADER_ROLES: Readonly<Record<string, string>> = Object.freeze({
	col: 'columnheader',
	row: 'rowheader',
})

/**
 * Names the role each listed tag carries in the accessibility tree when it declares none of its
 * own.
 *
 * @remarks
 * Membership is the contract. The map answers for the sectioning elements `ARTICLE`, `ASIDE`,
 * `FOOTER`, `HEADER`, `MAIN`, `NAV`, `SEARCH`, and `SECTION`; the headings `H1` through `H6`; the
 * grouping and list elements `FIELDSET`, `FORM`, `HR`, `LI`, `OL`, and `UL`; the table elements
 * `TABLE`, `TBODY`, `THEAD`, `TR`, `TD`, and `TH`; and the widgets `BUTTON`, `DIALOG`, `IMG`,
 * `OPTION`, `OUTPUT`, `PROGRESS`, `SUMMARY`, and `TEXTAREA`.
 *
 * A tag the map omits carries no implicit role, so `readRole` returns `undefined` for it,
 * `describeTree` writes no line for it, and the walk continues straight into its children at the
 * depth the omitted element sat at. `A`, `INPUT`, and `SELECT` are absent deliberately: each takes
 * its role from an attribute rather than from its tag, and `readRole` answers for them from their
 * own anatomy.
 *
 * `SECTION` maps to `region`, which `readRole` withholds from an unnamed one, because an unnamed
 * section is not a landmark. `TH` maps to `columnheader`, which {@link HEADER_ROLES} replaces when
 * the cell declares a `scope`.
 */
export const IMPLICIT_ROLES: Readonly<Record<string, string>> = Object.freeze({
	ARTICLE: 'article',
	ASIDE: 'complementary',
	BUTTON: 'button',
	DIALOG: 'dialog',
	FIELDSET: 'group',
	FOOTER: 'contentinfo',
	FORM: 'form',
	H1: 'heading',
	H2: 'heading',
	H3: 'heading',
	H4: 'heading',
	H5: 'heading',
	H6: 'heading',
	HEADER: 'banner',
	HR: 'separator',
	IMG: 'img',
	LI: 'listitem',
	MAIN: 'main',
	NAV: 'navigation',
	OL: 'list',
	OPTION: 'option',
	OUTPUT: 'status',
	PROGRESS: 'progressbar',
	SEARCH: 'search',
	SECTION: 'region',
	SUMMARY: 'button',
	TABLE: 'table',
	TBODY: 'rowgroup',
	TD: 'cell',
	TEXTAREA: 'textbox',
	TH: 'columnheader',
	THEAD: 'rowgroup',
	TR: 'row',
	UL: 'list',
})

/**
 * Names the tester root's attribute holding the pressed pointer's page coordinates.
 *
 * @remarks
 * The value has the form `<x>x<y>`. The release removes it only after the button-up send resolves,
 * so a rejected send keeps the marker for a retry.
 */
export const POINTER_HOLD = 'data-pointer-hold'

/**
 * Names the console prefix written for browser journal and harness trace frames.
 */
export const JOURNAL_TRACE_PREFIX = '\u0000orkestrel:trace:'

/**
 * Holds the `console.debug` channel captured at module load for browser trace delivery.
 */
export const JOURNAL_TRACE_CHANNEL: (...data: unknown[]) => void = console.debug.bind(console)
