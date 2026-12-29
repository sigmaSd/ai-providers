// The type of "@sigmasd/ai-providers/catalog.json": the library's Catalog, instead of what TypeScript would work out
// from the file itself (slow, and too narrow to pass for one).

import type { Catalog } from "@sigmasd/ai-providers";

declare const catalog: Catalog;
export default catalog;
