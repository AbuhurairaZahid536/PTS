const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const controllerPath = path.resolve(
  __dirname,
  "../pts-farooqabad/backend/src/controllers/staff.controller.js",
);
const employeeWritePath = path.resolve(
  __dirname,
  "../pts-farooqabad/backend/src/integrations/zkbiotime/employeeWrite.service.js",
);
const sentStaff = [];
const executedQueries = [];
const departmentNames = [];

const fakeConnection = {
  async beginTransaction() {},
  async commit() {},
  async rollback() {},
  release() {},
  async query() {
    return [[], []];
  },
};

const staffRows = [
  {
    id: 1,
    employee_id: "PTS-001",
    first_name: "A",
    category_id: 3,
    category_name: "Administration",
    zkbiotime_department_id: null,
    branch_id: null,
  },
  {
    id: 2,
    employee_id: "TR-001",
    first_name: "B",
    category_id: 3,
    category_name: "Administration",
    zkbiotime_department_id: null,
    branch_id: null,
  },
];

let activeStaffRows = staffRows;
let activeTraineeRows = [{ employee_id: "tr-001", zkteco_emp_code: null }];
let courseDepartmentRows = [];

const pool = {
  async getConnection() {
    return fakeConnection;
  },
  async query(sql, params = []) {
    executedQueries.push(sql);
    if (sql.includes("FROM staff s")) return [activeStaffRows, []];
    if (sql.includes("FROM trainees")) {
      return [activeTraineeRows, []];
    }
    if (sql.includes("FROM courses") && sql.includes("SELECT DISTINCT")) {
      return [courseDepartmentRows, []];
    }
    if (sql.includes("FROM courses") && sql.includes("WHERE")) {
      const departmentId = Number(params[0]);
      return [
        courseDepartmentRows.some(
          (row) => Number(row.zkbiotime_department_id) === departmentId,
        )
          ? [{ id: 1 }]
          : [],
        [],
      ];
    }
    if (sql.includes("FROM platoons")) return [[], []];
    if (sql.includes("FROM staff_categories")) return [[], []];
    if (sql.includes("setting_value")) {
      return [[{ setting_value: "7" }], []];
    }
    return [{ affectedRows: 1 }, []];
  },
};

const dependencies = {
  "../config/db": { pool },
  "../models/staff.model": {},
  "../integrations/zkbiotime/employeeWrite.service": {
    async createOrUpdateZkStaff(options) {
      sentStaff.push(options);
      return { action: "CREATED", zkteco_employee_id: 901 };
    },
    async deleteZkEmployeeByCode() {},
    async syncStaffCategoryToZk(category) {
      departmentNames.push(category.category_name);
      return {
        id: category.category_name.startsWith("PTS Staff -") ? 21 : 20,
        dept_name: category.category_name,
      };
    },
    async syncStaffBranchToZk() {
      return { id: 30, position_name: "Office" };
    },
  },
  "../integrations/zkbiotime/client": {
    async getAreas() {
      return {
        count: 1,
        results: [{ id: 7, area_name: "Main Area" }],
        next: null,
      };
    },
  },
  "../integrations/zkbiotime/pagination": require(
    "../pts-farooqabad/backend/src/integrations/zkbiotime/pagination.js",
  ),
  "../models/settings.model": {
    async ensureSystemSettingsTable() {},
  },
  "../services/audit.service": {
    async logRequestAudit() {},
    async logBulkAudit() {},
  },
};

const context = {
  module: { exports: {} },
  exports: {},
  require(name) {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unexpected dependency: ${name}`);
  },
};

vm.runInNewContext(
  fs.readFileSync(controllerPath, "utf8"),
  context,
  { filename: controllerPath },
);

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
  const controller = context.module.exports;
  const areaResponse = makeResponse();

  await controller.listStaffZkAreas({}, areaResponse, (error) => {
    throw error;
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(areaResponse.body.data.areas)),
    [{ id: 7, name: "Main Area" }],
  );
  assert.equal(areaResponse.body.data.default_area_id, 7);

  const response = makeResponse();
  await controller.syncAllStaffToZk(
    { body: { area_id: 7 }, user: { id: 5 } },
    response,
    (error) => {
      throw error;
    },
  );

  assert.equal(response.statusCode, 207);
  assert.equal(response.body.data.total, 2);
  assert.equal(response.body.data.created, 1);
  assert.equal(response.body.data.conflicts, 1);
  assert.equal(sentStaff.length, 1);
  assert.equal(sentStaff[0].staff.employee_id, "PTS-001");
  assert.equal(sentStaff[0].defaultAreaId, 7);
  assert.ok(
    executedQueries.some((sql) =>
      sql.includes("INSERT INTO system_settings"),
    ),
  );

  activeStaffRows = [
    {
      id: 3,
      employee_id: "STAFF-003",
      first_name: "C",
      category_id: 8,
      category_name: "Security Staff",
      zkbiotime_department_id: null,
      branch_id: null,
    },
  ];
  activeTraineeRows = [];
  courseDepartmentRows = [{ zkbiotime_department_id: 20 }];
  sentStaff.length = 0;
  departmentNames.length = 0;

  const fallbackResponse = makeResponse();
  await controller.syncAllStaffToZk(
    { body: { area_id: 7 }, user: { id: 5 } },
    fallbackResponse,
    (error) => {
      throw error;
    },
  );

  assert.equal(fallbackResponse.body.data.created, 1);
  assert.equal(fallbackResponse.body.data.failed, 0);
  assert.deepEqual(departmentNames, [
    "Security Staff",
    "PTS Staff - Security Staff (8)",
  ]);
  assert.equal(sentStaff.length, 1);
  assert.equal(sentStaff[0].mappedDepartment.id, 21);

  let writtenPayload;
  const employeeConnection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async query() {
      return [[], []];
    },
  };
  const employeeWriteContext = {
    module: { exports: {} },
    exports: {},
    require(name) {
      if (name === "../../config/db") {
        return {
          pool: {
            async getConnection() {
              return employeeConnection;
            },
            async query() {
              return [[], []];
            },
          },
        };
      }
      if (name === "./client") {
        return {
          async getEmployees() {
            return { results: [] };
          },
          async getAreas() {
            return {
              count: 1,
              results: [{ id: 7, area_name: "Main Area" }],
              next: null,
            };
          },
          async getEmployee() {
            return null;
          },
          async getDepartments() {
            throw new Error("Resolved Department should be reused.");
          },
          async createEmployee(payload) {
            writtenPayload = payload;
            return { id: 901 };
          },
          async updateEmployee() {
            throw new Error("No BioTime employee should exist yet.");
          },
          async deleteEmployee() {},
          async createDepartment() {
            throw new Error("Resolved Department should be reused.");
          },
          async updateDepartment() {
            throw new Error("Resolved Department should be reused.");
          },
          async createPosition() {
            throw new Error("Resolved Position should be reused.");
          },
          async updatePosition() {
            throw new Error("Resolved Position should be reused.");
          },
          async getPositions() {
            throw new Error("Resolved Position should be reused.");
          },
        };
      }
      if (name === "./pagination") {
        return require(
          "../pts-farooqabad/backend/src/integrations/zkbiotime/pagination.js",
        );
      }
      if (name === "../../models/settings.model") {
        return {
          async ensureSystemSettingsTable() {},
        };
      }
      throw new Error(`Unexpected employee-write dependency: ${name}`);
    },
  };
  vm.runInNewContext(
    fs.readFileSync(employeeWritePath, "utf8"),
    employeeWriteContext,
    { filename: employeeWritePath },
  );
  const writeResult =
    await employeeWriteContext.module.exports.createOrUpdateZkStaff({
      staff: { id: 1, employee_id: "PTS-001", first_name: "A" },
      category: { id: 3, category_name: "Administration" },
      branch: { id: 4, branch_name: "Office" },
      mappedDepartment: { id: 20 },
      mappedPosition: { id: 30 },
      defaultAreaId: 7,
    });

  assert.equal(writeResult.action, "CREATED");
  assert.equal(writtenPayload.emp_code, "PTS-001");
  assert.equal(writtenPayload.department, 20);
  assert.equal(writtenPayload.position, 30);
  assert.deepEqual(
    JSON.parse(JSON.stringify(writtenPayload.area)),
    [7],
  );

  await employeeWriteContext.module.exports.createOrUpdateZkStaff({
    staff: { id: 2, employee_id: "PTS-002", first_name: "B" },
    category: { id: 3, category_name: "Administration" },
    branch: null,
    mappedDepartment: { id: 20 },
    mappedPosition: null,
  });
  assert.equal(writtenPayload.emp_code, "PTS-002");
  assert.deepEqual(
    JSON.parse(JSON.stringify(writtenPayload.area)),
    [7],
  );
  console.log(
    "PASS PTS Staff push uses the selected BioTime Area, syncs active Staff only, blocks active-Trainee collisions, and creates BioTime employees with mapped masters",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
