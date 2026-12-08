import { handleRequest } from "./board.mjs";

export default {
  fetch(request) {
    return handleRequest(request);
  },
};
