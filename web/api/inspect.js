import { toVercelHandler } from "./_bridge.js";
import { onRequest } from "../functions/api/inspect.js";
export default toVercelHandler(onRequest);
