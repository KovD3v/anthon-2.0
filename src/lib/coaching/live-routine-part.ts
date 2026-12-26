/**
 * The id of the routine proposal part the server streams before the answer
 * is saved. The saved part has no id, so the client tells the two apart by it.
 * A fixed id also makes a second copy replace the first instead of adding one.
 */
export const LIVE_ROUTINE_PART_ID = "routine-proposal";
