/** Role identity and color rules shared by the room editor and Host. */
/** Valid subagent name pattern enforced across Swarm member slugs. */
export const SLUG_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u

/** Reserved slugs that cannot be assigned to room members. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(['lead', 'all', 'everyone'])

/** CSS shorthand, RGB and alpha-inclusive hex colors accepted on role badges. */
export const COLOR_PATTERN = /^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/iu
