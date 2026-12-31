import http from "k6/http";
import { check, sleep } from "k6";

/**
 * Light staging load test for CollegeBazar / ShareHub API.
 *
 * Run public read benchmark (50 VUs, 30s):
 *   k6 run -e BASE_URL=https://api-staging.example.com scripts/load-test.k6.js
 *
 * Optional concurrent double-booking check (set both pending IDs & owner cookie):
 *   k6 run -e BASE_URL=... -e OWNER_COOKIE="sh_session=..." -e BORROW_ID_A=... -e BORROW_ID_B=... scripts/load-test.k6.js
 */
const BASE_URL = (__ENV.BASE_URL || "http://localhost:3000").replace(/\/$/, "");

export const options = {
  scenarios: {
    public_reads: {
      executor: "ramping-vus",
      startVUs: 5,
      stages: [
        { duration: "10s", target: 25 },
        { duration: "20s", target: 50 },
        { duration: "10s", target: 0 },
      ],
      exec: "publicReads",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.02"],
    http_req_duration: ["p(95)<1500"],
  },
};

export function publicReads() {
  const endpoints = [
    "/api/v1/health",
    "/api/v1/communities",
    "/api/v1/categories",
    "/api/v1/listings?limit=20",
    "/api/v1/listings?kind=lend&limit=20",
  ];
  const path = endpoints[Math.floor(Math.random() * endpoints.length)];
  const res = http.get(`${BASE_URL}${path}`, {
    headers: { Accept: "application/json" },
  });

  check(res, {
    "status is 200": (r) => r.status === 200,
    "no x-robots leakage gap": (r) =>
      (r.headers["X-Robots-Tag"] || r.headers["x-robots-tag"] || "").includes("noindex"),
  });

  sleep(0.5);
}

// Optional manual smoke helper for verifying GiST double-booking exclusion under staging load.
export function doubleBookingSmoke() {
  const cookie = __ENV.OWNER_COOKIE;
  const idA = __ENV.BORROW_ID_A;
  const idB = __ENV.BORROW_ID_B;
  if (!cookie || !idA || !idB) return;

  const responses = http.batch([
    [
      "POST",
      `${BASE_URL}/api/v1/borrow-requests/${idA}/approve`,
      "{}",
      {
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          "Idempotency-Key": `k6-race-a-${Date.now()}`,
          Origin: __ENV.SITE_ORIGIN || "http://localhost:3001",
        },
      },
    ],
    [
      "POST",
      `${BASE_URL}/api/v1/borrow-requests/${idB}/approve`,
      "{}",
      {
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          "Idempotency-Key": `k6-race-b-${Date.now()}`,
          Origin: __ENV.SITE_ORIGIN || "http://localhost:3001",
        },
      },
    ],
  ]);

  const statuses = responses.map((r) => r.status).sort();
  check(statuses, {
    "at most one overlapping approval succeeded": (s) =>
      (s[0] === 200 && s[1] === 409) || (s[0] === 409 && s[1] === 409),
  });
}
