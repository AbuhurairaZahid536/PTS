const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const controllerPath = path.resolve(
  __dirname,
  "../pts-farooqabad/backend/src/controllers/trainee.controller.js",
);

const previewRows = [
  {
    trainee_id: 12,
    trainee_employee_id: "TR-012",
    trainee_zkteco_emp_code: "ST-012",
    trainee_first_name: "Ali",
    trainee_last_name: "Khan",
    course_name: "Course A",
    platoon_number: 1,
    is_staff_exempt: 0,
    staff_employee_id: "ST-012",
    staff_first_name: "Ali",
    staff_last_name: "Khan",
    matched_by: "ZKBioTime code",
  },
  {
    trainee_id: 12,
    trainee_employee_id: "TR-012",
    trainee_zkteco_emp_code: "ST-012",
    trainee_first_name: "Ali",
    trainee_last_name: "Khan",
    course_name: "Course A",
    platoon_number: 1,
    is_staff_exempt: 0,
    staff_employee_id: "ST-012",
    staff_first_name: "Ali",
    staff_last_name: "Khan",
    matched_by: "ZKBioTime code",
  },
];

let connectionCalls = [];
let poolQueryRows = previewRows;
let zkDeleteCalls = 0;
let bulkAuditCalls = [];

const connection = {
  async beginTransaction() {
    connectionCalls.push("begin");
  },
  async commit() {
    connectionCalls.push("commit");
  },
  async rollback() {
    connectionCalls.push("rollback");
  },
  release() {
    connectionCalls.push("release");
  },
  async query(sql) {
    connectionCalls.push(sql);
    if (sql.includes("SELECT")) return [poolQueryRows, []];
    if (sql.includes("UPDATE trainees")) {
      return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected SQL in cleanup test: ${sql}`);
  },
};

const dependencies = {
  "../config/db": {
    pool: {
      async query(sql) {
        assert.match(sql, /UPPER\(TRIM\(COALESCE\(s\.employee_id/);
        assert.match(sql, /UPPER\(TRIM\(COALESCE\(t\.zkteco_emp_code/);
        assert.match(sql, /t\.is_deleted = 0/);
        return [poolQueryRows, []];
      },
      async getConnection() {
        return connection;
      },
    },
  },
  "../models/trainee.model": {},
  "../services/traineeMaster.service": {},
  "../integrations/zkbiotime/employeeWrite.service": {
    async deleteZkEmployeeByCode() {
      zkDeleteCalls += 1;
    },
  },
  "../models/trainingDrop.model": {},
  "../services/audit.service": {
    async logRequestAudit() {},
    async logBulkAudit(_req, options) {
      bulkAuditCalls.push(options);
    },
  },
  "../jobs/courseLifecycle.job": {},
  "../services/courseZkLifecycle.service": {},
};

const context = {
  module: { exports: {} },
  exports: {},
  require(name) {
    if (name === "exceljs") return {};
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unexpected dependency: ${name}`);
  },
};

vm.runInNewContext(
  fs.readFileSync(controllerPath, "utf8"),
  context,
  { filename: controllerPath },
);

const controller = context.module.exports;

function makeResponse() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

(async () => {
  const previewResponse = makeResponse();
  await controller.listStaffTraineeIdOverlaps({}, previewResponse, (error) => {
    throw error;
  });
  assert.equal(previewResponse.payload.data.total, 1);
  assert.equal(
    previewResponse.payload.data.rows[0].staff_matches[0].matched_by,
    "ZKBioTime code",
  );

  connectionCalls = [];
  bulkAuditCalls = [];
  const deleteResponse = makeResponse();
  await controller.softDeleteStaffTraineeIdOverlaps(
    {
      body: { ids: [12], confirmation: "REMOVE 1" },
      user: { id: 5 },
      ip: "127.0.0.1",
    },
    deleteResponse,
    (error) => {
      throw error;
    },
  );

  assert.equal(deleteResponse.statusCode, 200);
  assert.equal(deleteResponse.payload.data.deleted, 1);
  assert.ok(connectionCalls.some((sql) => String(sql).includes("UPDATE trainees")));
  assert.ok(connectionCalls.includes("commit"));
  assert.equal(bulkAuditCalls.length, 1);
  assert.equal(bulkAuditCalls[0].summary.biotime_preserved, true);
  assert.equal(bulkAuditCalls[0].summary.linked_history_preserved, true);
  assert.equal(zkDeleteCalls, 0);

  connectionCalls = [];
  const staleResponse = makeResponse();
  poolQueryRows = [];
  await controller.softDeleteStaffTraineeIdOverlaps(
    {
      body: { ids: [12], confirmation: "REMOVE 1" },
      user: { id: 5 },
    },
    staleResponse,
    (error) => {
      throw error;
    },
  );
  assert.equal(staleResponse.statusCode, 409);
  assert.ok(connectionCalls.includes("rollback"));
  assert.equal(
    connectionCalls.some((sql) => String(sql).includes("UPDATE trainees")),
    false,
  );

  console.log(
    "PASS overlap cleanup previews active Staff/Trainee Employee ID and BioTime-code matches, soft-deletes only matched profiles, preserves BioTime/history, and rejects stale previews",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
