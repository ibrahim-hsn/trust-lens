import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/store.js";
export default toVercelHandler(onRequest);
