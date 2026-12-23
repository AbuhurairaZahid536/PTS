import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { filterDepartmentDashboardData } from "../frontend/src/utils/dashboardDepartmentFilter.js";

const source = {
  trainee_roster: [
    { id: 1, course_id: 2, course_name: "Department" },
    { id: 2, course_id: 3, course_name: "Recruit Course" },
  ],
  trainee_morning: {
    total: 2,
    rows: [
      { subject_id: 1, course_name: "Department", attendance_status: "NOT_PROCESSED" },
      { subject_id: 2, course_name: "Recruit Course", attendance_status: "PRESENT" },
    ],
  },
  trainee_evening: {
    total: 2,
    rows: [
      { subject_id: 1, attendance_status: "NOT_PROCESSED" },
      { subject_id: 2, attendance_status: "PRESENT" },
    ],
  },
  supporting_data: {
    training_drops: [
      { trainee_id: 1, course_name: "Department" },
      { trainee_id: 2, course_name: "Recruit Course" },
    ],
    trainee_leaves: [
      { trainee_id: 1 },
      { trainee_id: 2 },
    ],
    trainee_osd: [{ trainee_id: 1 }],
    trainee_home_rest: [{ trainee_id: 1 }],
    trainee_medical_rest: [{ trainee_id: 1 }],
    staff_leaves: [{ subject_id: 1 }],
    weekends: [{ id: 1 }],
  },
};

const filtered = filterDepartmentDashboardData(source);

assert.deepEqual(filtered.trainee_roster.map(({ id }) => id), [2]);
assert.deepEqual(filtered.trainee_morning.rows.map(({ subject_id }) => subject_id), [2]);
assert.equal(filtered.trainee_morning.total, 1);
assert.deepEqual(filtered.trainee_evening.rows.map(({ subject_id }) => subject_id), [2]);
assert.equal(filtered.trainee_evening.total, 1);
assert.deepEqual(filtered.supporting_data.training_drops.map(({ trainee_id }) => trainee_id), [2]);
assert.deepEqual(filtered.supporting_data.trainee_leaves.map(({ trainee_id }) => trainee_id), [2]);
assert.equal(filtered.supporting_data.trainee_osd.length, 0);
assert.equal(filtered.supporting_data.trainee_home_rest.length, 0);
assert.equal(filtered.supporting_data.trainee_medical_rest.length, 0);
assert.equal(filtered.supporting_data.staff_leaves.length, 1);
assert.equal(filtered.supporting_data.weekends.length, 1);

const dashboardSource = await readFile(
  new URL("../frontend/src/pages/Dashboard.jsx", import.meta.url),
  "utf8"
);
assert.match(dashboardSource, /\["No Timetable"\]/);
assert.doesNotMatch(dashboardSource, /\["No Timetable","Not Processed"\]/);

assert.equal(source.trainee_roster.length, 2);
console.log("PASS Department trainees excluded from Dashboard totals, attendance, and operational lists without changing source data or staff rows");
