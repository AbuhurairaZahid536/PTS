const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const biometricControllerPath = path.resolve(
  __dirname,
  "../pts-farooqabad/backend/src/controllers/biometric.controller.js",
);
const controllerPath = path.resolve(
  __dirname,
  "../pts-farooqabad/backend/src/controllers/attendance.controller.js",
);
const processed = [];
let biometricSync = {
  date: null,
  batch_id: null,
  complete: true,
  failed: 0,
  received: 10,
  synced: 10,
};
const mocks = {
  "../services/attendanceEngine.service": {
    async processAttendanceDate(options) {
      processed.push(options);
      return {
        attendance_date: options.attendanceDate,
        subject_type: options.subjectType || "ALL",
        records: 5,
        failed: 0,
      };
    },
  },
  "../models/attendance.model": {},
  "./biometric.controller": {
    async syncTransactionsForAttendanceDate(date) {
      biometricSync.date = date;
      return biometricSync;
    },
  },
};

const context = {
  module: { exports: {} },
  exports: {},
  Date,
  Intl,
  require(name) {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    throw new Error(`Unexpected dependency: ${name}`);
  },
};
vm.runInNewContext(
  fs.readFileSync(controllerPath, "utf8"),
  context,
  { filename: controllerPath },
);

let coordinatedSyncCalls = 0;
let fullDateSyncCalls = 0;
const biometricMocks = {
  "../services/biometric.service": {
    async syncTransactionsByDate(date) {
      fullDateSyncCalls += 1;
      return {
        date,
        batch_id: `TX-${date}-${fullDateSyncCalls}`,
        complete: true,
        failed: 0,
      };
    },
  },
  "../services/biometricLive.service": {},
  "../services/attendanceEngine.service": {},
  "../services/absenceEpisode.service": {},
  "../integrations/zkbiotime/employeeSync.service": {},
  "../integrations/zkbiotime/syncCoordinator": {
    async runSingleFlight(_key, task) {
      coordinatedSyncCalls += 1;
      if (coordinatedSyncCalls === 1) {
        const date = pakistanDate();
        return {
          date,
          batch_id: `TX-${date}-live`,
          sync_mode: "LIVE",
          complete: true,
        };
      }
      return task();
    },
    runExclusive(_key, task) {
      return task();
    },
  },
};
const biometricContext = {
  module: { exports: {} },
  exports: {},
  Date,
  Intl,
  setImmediate,
  require(name) {
    if (Object.hasOwn(biometricMocks, name)) return biometricMocks[name];
    throw new Error(`Unexpected dependency: ${name}`);
  },
};
vm.runInNewContext(
  fs.readFileSync(biometricControllerPath, "utf8"),
  biometricContext,
  { filename: biometricControllerPath },
);

function pakistanDate() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(
    parts
      .filter((part) => ["year", "month", "day"].includes(part.type))
      .map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day}`;
}

function makeResponse() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

(async () => {
  const date = pakistanDate();
  const dateSync =
    await biometricContext.module.exports.syncTransactionsForAttendanceDate(
      date,
    );
  assert.equal(dateSync.date, date);
  assert.equal(fullDateSyncCalls, 1);
  assert.equal(coordinatedSyncCalls, 2);

  const controller = context.module.exports;
  let response = makeResponse();

  await controller.processAttendance(
    { body: { attendance_date: date, subject_type: "STAFF" } },
    response,
    (error) => {
      throw error;
    },
  );

  assert.equal(biometricSync.date, date);
  assert.equal(processed.at(-1).subjectType, "STAFF");
  assert.equal(response.body.data.biometric_sync.success, true);

  biometricSync = {
    date,
    batch_id: `TX-${date}-test`,
    complete: false,
    failed: 1,
  };
  const processCount = processed.length;
  response = makeResponse();

  await controller.processAttendance(
    { body: { attendance_date: date, subject_type: "STAFF" } },
    response,
    (error) => {
      throw error;
    },
  );

  assert.equal(response.statusCode, 409);
  assert.equal(processed.length, processCount);
  assert.match(response.body.message, /no Present\/Absent results were guessed/i);
  console.log("PASS Current-date Staff processing syncs first, limits recalculation to Staff, and blocks guessed absences on incomplete sync");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
