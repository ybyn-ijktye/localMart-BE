import * as winston from "winston";

const isProduction = process.env.NODE_ENV === "production";

// JSON.stringify turns an Error into {}, so `{ error: err }` would log nothing useful.
const serializeErrors = winston.format((info) => {
  for (const [key, value] of Object.entries(info)) {
    if (value instanceof Error) {
      info[key] = { name: value.name, message: value.message, stack: value.stack };
    }
  }
  return info;
});

// Cloud Logging reads `severity` from a JSON line on stdout; without it every line is "DEFAULT".
const SEVERITY: Record<string, string> = {
  error: "ERROR",
  warn: "WARNING",
  info: "INFO",
  http: "INFO",
  verbose: "DEBUG",
  debug: "DEBUG",
  silly: "DEBUG",
};
const cloudSeverity = winston.format((info) => {
  info.severity = SEVERITY[info.level] ?? "DEFAULT";
  return info;
});

const logger = winston.createLogger({
  level: "info",
  // Tests assert on responses; their expected failures are not incidents.
  silent: process.env.NODE_ENV === "test",
  format: winston.format.combine(
    serializeErrors(),
    winston.format.timestamp(),
    winston.format.json(),
  ),
  // Cloud Run's filesystem is in memory and nobody reads files there, so production
  // logs go to stdout only, where Cloud Logging picks them up.
  transports: isProduction
    ? [
        new winston.transports.Console({
          format: winston.format.combine(cloudSeverity(), winston.format.json()),
        }),
      ]
    : [
        new winston.transports.File({ filename: "error.log", level: "error" }),
        new winston.transports.File({ filename: "combined.log" }),
        new winston.transports.Console({
          format: winston.format.simple(),
        }),
      ],
});

export default logger;
