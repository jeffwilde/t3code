import * as BurnRoutes from "./burnRoutes.ts";

/** Passes every route through until workstream W6 supplies the real resolver layer here. */
export const layer = BurnRoutes.layerPassThrough;
