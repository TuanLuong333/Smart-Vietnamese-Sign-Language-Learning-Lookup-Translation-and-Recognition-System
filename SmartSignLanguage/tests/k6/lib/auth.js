import http from "k6/http";
import { config } from "../config.js";
import { expectStatus, jsonHeaders, parseJson } from "./http.js";

function authRequest(action, payload, expectedStatus) {
  const params = {
    ...jsonHeaders(),
    responseCallback: http.expectedStatuses(expectedStatus),
  };
  const response = http.post(
    `${config.appBaseUrl}/api/auth/${action}`,
    JSON.stringify(payload),
    params,
  );
  expectStatus(response, expectedStatus, action);
  return { body: parseJson(response, action) };
}

export function registerUser(user, expectedStatus = 201) {
  return authRequest("register", user, expectedStatus);
}

export function login(email, password, expectedStatus = 200) {
  return authRequest("login", { email, password }, expectedStatus);
}
