import { buildApp } from "./app.js";

await buildApp().listen({ port: 3000, host: "0.0.0.0" });
