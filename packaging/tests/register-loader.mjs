// Registers ./resolve-hook.mjs. Loaded via `node --import` in the test
// scripts; see that file for why the client source needs it under Node.
import { register } from "node:module";

register("./resolve-hook.mjs", import.meta.url);
