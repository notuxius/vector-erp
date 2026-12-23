const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { parseEnv } = require("node:util");

const env = parseEnv(readFileSync(resolve(__dirname, "../.env"), "utf8"));
module.exports = {
    httpPort: env.HTTP_PORT || 8080,
    adminLogin: { usr: env.ADMIN_LOGIN_EMAIL || "Administrator", pwd: env.ADMIN_PASSWORD },
};
