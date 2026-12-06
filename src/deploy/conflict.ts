/** The object Helm would not take over, as `Kind "name"` just before its namespace. */
const OBJECT = /([A-Za-z]{1,64}) "([^"]{1,253})" in namespace/;
/** The release that holds it. */
const HOLDER = /current value is "([^"]+)"/;
/** Helm's words for an object another release owns. */
const REFUSAL = 'exists and cannot be imported into the current release';

/**
 * A deploy that Helm refused because another crew's release already owns an object of the same name, in plain words:
 * which object, and which crew has it. Undefined when the error is not that one.
 */
export function conflictWords(text: string, moot?: string): string | undefined {
  if (!text.includes(REFUSAL)) return undefined;
  const object = OBJECT.exec(text);
  const holder = HOLDER.exec(text);
  if (!object || !holder) return undefined;
  const where = moot ? ` in the Moot ${moot}` : ' in this Moot';
  return `The ${object[1]} ${object[2]} already exists${where}: it belongs to the crew ${holder[1]}. Rename it in this crew's source so the two crews do not share a name, or deploy this crew to another Moot.`;
}
