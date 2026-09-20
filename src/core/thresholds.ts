// Tunable constants. Every value here is exercised by the fixture tests; change them together.

/** Upper bound of the render scale (1 PDF point = RENDER_SCALE_MAX pixels). */
export const RENDER_SCALE_MAX = 2;
/** Longest canvas edge in pixels; large pages render at a lower scale to stay within it. */
export const CANVAS_LONG_EDGE_MAX = 3000;
/** Text runs shorter than this (in device pixels) cannot be judged reliably and are reported as review. */
export const MIN_ITEM_HEIGHT_PX = 6;
/** Luminance range (0–255) below which a sampled region counts as one uniform colour. */
export const UNIFORM_RANGE_MAX = 24;
/** Mean luminance (0–255) at or below which a uniform region counts as a dark cover. */
export const DARK_MEAN_MAX = 128;
/** Fill luminance (0–255) at or above which text is treated as drawn in a near-background colour. */
export const LIGHT_FILL_MIN = 232;
/** Maximum number of pixels sampled per text item. */
export const MAX_SAMPLES_PER_ITEM = 4096;
/** Per-page render budget. */
export const RENDER_TIMEOUT_MS = 10_000;
/** Budget for examining earlier revisions of the file. */
export const HISTORY_TIMEOUT_MS = 20_000;
/** Maximum number of earlier revisions opened. */
export const HISTORY_MAX_REVISIONS = 5;
/** Above this size only the two most recent earlier revisions are examined. */
export const HISTORY_LARGE_FILE_BYTES = 50 * 1024 * 1024;
/** Budget for the term and pattern scan worker. */
export const SCAN_TIMEOUT_MS = 20_000;
/** Files above this size are refused. */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;
/** Above this page count the UI asks before analysing every page. */
export const LARGE_PAGE_COUNT = 300;
