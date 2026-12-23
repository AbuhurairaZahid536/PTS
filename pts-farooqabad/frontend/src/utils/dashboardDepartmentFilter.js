const DEPARTMENT_COURSE_NAME = "department";

const TRAINEE_SUPPORT_KEYS = [
  "training_drops",
  "trainee_leaves",
  "trainee_osd",
  "trainee_home_rest",
  "trainee_medical_rest",
];

function isDepartmentCourse(record) {
  return (
    String(record?.course_name || "")
      .trim()
      .toLowerCase() === DEPARTMENT_COURSE_NAME
  );
}

function filterTraineeRows(rows, excludedTraineeIds) {
  if (!Array.isArray(rows)) {
    return rows;
  }

  return rows.filter((row) => {
    if (isDepartmentCourse(row)) {
      return false;
    }

    const traineeId =
      row?.subject_id ??
      row?.trainee_id;

    return (
      traineeId == null ||
      !excludedTraineeIds.has(String(traineeId))
    );
  });
}

function filterAttendanceReport(report, excludedTraineeIds) {
  if (!report || !Array.isArray(report.rows)) {
    return report;
  }

  const rows = filterTraineeRows(
    report.rows,
    excludedTraineeIds
  );

  return {
    ...report,
    rows,
    total: rows.length,
  };
}

export function filterDepartmentDashboardData(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return snapshot;
  }

  const traineeRoster = Array.isArray(snapshot.trainee_roster)
    ? snapshot.trainee_roster
    : [];
  const excludedTraineeIds = new Set(
    traineeRoster
      .filter(isDepartmentCourse)
      .map((record) => record?.id)
      .filter((id) => id != null)
      .map(String)
  );

  const supportingData = {
    ...(snapshot.supporting_data || {}),
  };

  TRAINEE_SUPPORT_KEYS.forEach((key) => {
    supportingData[key] = filterTraineeRows(
      supportingData[key],
      excludedTraineeIds
    );
  });

  return {
    ...snapshot,
    trainee_roster: traineeRoster.filter(
      (record) => !isDepartmentCourse(record)
    ),
    trainee_morning: filterAttendanceReport(
      snapshot.trainee_morning,
      excludedTraineeIds
    ),
    trainee_evening: filterAttendanceReport(
      snapshot.trainee_evening,
      excludedTraineeIds
    ),
    supporting_data: supportingData,
  };
}
