// What the logic uses of the site's Models screen; the screen itself is not here.

/** The models (models()), the open model (model(id)) and Retrain's statuses (central uuid → status), set by the app's wiring. */
export const box = { list: [], detail: null, retrains: {} };

/** The models' hash route: ids are `<source>:<key>`, kept readable. */
export const modelHref = (id) => `#models/${encodeURIComponent(id).replace(/%3A/gi, ':')}`;
