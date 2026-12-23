const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const sqlCalls = [];
let transaction = null;
let auditSummary = null;
let existingStaffRows = [];

const connection = {
  async beginTransaction() {
    transaction = "started";
  },
  async commit() {
    transaction = "committed";
  },
  async rollback() {
    transaction = "rolled-back";
  },
  release() {},
  async query(sql) {
    const normalized = sql.replace(/\s+/g, " ").trim();
    sqlCalls.push(normalized);

    if (normalized.startsWith("SELECT id, employee_id, cnic, is_deleted")) {
      return [existingStaffRows, []];
    }
    if (normalized.startsWith("SELECT id, category_name, is_active")) {
      return [[{ id: 8, category_name: "Operations", is_active: 1 }], []];
    }
    if (normalized.startsWith("SELECT id, branch_name, is_active")) {
      return [[{ id: 9, branch_name: "HQ", is_active: 1 }], []];
    }
    return [{ affectedRows: 1, insertId: 101 }, []];
  },
};

const mocks = {
  "../config/db": {
    pool: {
      async getConnection() {
        return connection;
      },
      async query() {
        return [[], []];
      },
    },
  },
  "../models/staff.model": {},
  "../integrations/zkbiotime/employeeWrite.service": {},
  "../services/audit.service": {
    async logRequestAudit() {},
    async logBulkAudit(_req, details) {
      auditSummary = details.summary;
    },
  },
};

const controllerPath = path.join(
  root,
  "pts-farooqabad/backend/src/controllers/staff.controller.js",
);
const context = {
  module: { exports: {} },
  exports: {},
  Buffer,
  console,
  Date,
  require(name) {
    return Object.hasOwn(mocks, name)
      ? mocks[name]
      : require(path.resolve(path.dirname(controllerPath), name));
  },
};
vm.runInNewContext(
  fs.readFileSync(controllerPath, "utf8"),
  context,
  { filename: controllerPath },
);

const controller = context.module.exports;
const record = {
  employee_id: "T-100",
  first_name: "Test",
  last_name: null,
  category_name: "Operations",
  branch_name: "HQ",
  joining_date: "2020-02-29",
  status: "ACTIVE",
};

const payload = {
  format: "pts-staff-transfer",
  version: 1,
  record_count: 1,
  records: [record],
};

assert.equal(controller.validateStaffTransferPayload(payload).length, 1);
assert.throws(
  () =>
    controller.validateStaffTransferPayload({
      ...payload,
      record_count: 2,
      records: [record, record],
    }),
  /Duplicate Employee ID/,
);
assert.throws(
  () =>
    controller.validateStaffTransferPayload({
      ...payload,
      record_count: 2,
    }),
  /Invalid Staff transfer file/,
);
assert.throws(
  () =>
    controller.validateStaffTransferPayload({
      ...payload,
      records: [{ ...record, joining_date: "2025-02-31" }],
    }),
  /Invalid joining date/,
);

function makeRequest(mode) {
  return {
    query: { mode },
    file: { buffer: Buffer.from(JSON.stringify(payload)) },
    user: { id: 1 },
  };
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
  let response = makeResponse();
  await controller.transferStaff(makeRequest("preview"), response, (error) => {
    throw error;
  });
  assert.equal(response.body.data.create, 1);
  assert.equal(response.body.message.includes("No records were changed"), true);
  assert.equal(transaction, "rolled-back");
  assert.equal(sqlCalls.some((sql) => sql.startsWith("INSERT INTO staff")), false);

  sqlCalls.length = 0;
  response = makeResponse();
  await controller.transferStaff(makeRequest("apply"), response, (error) => {
    throw error;
  });
  assert.equal(response.body.success, true);
  assert.equal(transaction, "committed");
  assert.equal(sqlCalls.some((sql) => sql.startsWith("INSERT INTO staff")), true);
  assert.equal(sqlCalls.some((sql) => sql.includes("trainees")), false);
  assert.equal(auditSummary.create, 1);

  existingStaffRows = [
    { id: 7, employee_id: "T-100", cnic: null, is_deleted: 1 },
  ];
  sqlCalls.length = 0;
  response = makeResponse();
  await controller.transferStaff(makeRequest("preview"), response, (error) => {
    throw error;
  });
  assert.equal(response.body.data.restore, 1);
  assert.equal(transaction, "rolled-back");

  sqlCalls.length = 0;
  response = makeResponse();
  await controller.transferStaff(makeRequest("apply"), response, (error) => {
    throw error;
  });
  assert.equal(response.body.data.restore, 1);
  assert.equal(sqlCalls.some((sql) => sql.startsWith("INSERT INTO staff")), false);
  assert.equal(
    sqlCalls.some(
      (sql) => sql.startsWith("UPDATE staff") && sql.includes("is_deleted = 0"),
    ),
    true,
  );
  const restoreUpdate = sqlCalls.find((sql) => sql.startsWith("UPDATE staff"));
  assert.match(restoreUpdate, /first_name = \?/);
  assert.match(restoreUpdate, /last_name = \?/);
  assert.doesNotMatch(restoreUpdate, /father_name = \?|cnic = \?|phone = \?/);
  assert.equal(sqlCalls.some((sql) => sql.includes("zkteco_emp_id")), false);
  console.log("PASS Staff transfer validates input, previews without writes, restores existing IDs and leaves trainees/biometric fields untouched");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
