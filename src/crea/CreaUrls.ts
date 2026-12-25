/** URLs shared by the Crea client and display code. No Discord handlers or grant machinery needed here. */
export const CREA_APP_URL = process.env.CREA_APP_URL || "https://crea.llamamc.org/";
/** The server-to-server transport can use the loopback interface. Discord must see the public origin. */
export const CREA_PUBLIC_API_URL = (process.env.CREA_PUBLIC_API_URL?.trim() || "https://capi.llamamc.org").replace(/\/+$/, "");
export const CREA_API_URL = (process.env.CREA_API_URL || CREA_PUBLIC_API_URL).replace(/\/+$/, "");
