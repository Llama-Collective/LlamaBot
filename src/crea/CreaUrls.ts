/** URLs shared by the Crea client and display code. No Discord handlers or grant machinery needed here. */
export const CREA_APP_URL = process.env.CREA_APP_URL || "https://crea.llamamc.org/";
export const CREA_API_URL = (process.env.CREA_API_URL || "https://capi.llamamc.org").replace(/\/+$/, "");
