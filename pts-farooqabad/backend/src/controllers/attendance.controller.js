const {
  processAttendanceDate,
} = require(
  "../services/attendanceEngine.service"
);

const {
  getAttendanceRecords,
  getSummary,
} = require(
  "../models/attendance.model"
);

const {
  syncTransactionsForAttendanceDate,
} = require("./biometric.controller");

function getPakistanDate() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const values = {};
  for (const part of parts) {
    if (["year", "month", "day"].includes(part.type)) {
      values[part.type] = part.value;
    }
  }

  return `${values.year}-${values.month}-${values.day}`;
}

/*
|--------------------------------------------------------------------------
| PROCESS
|--------------------------------------------------------------------------
*/

async function processAttendance(
  req,
  res,
  next
) {
  try {
    const attendanceDate =
      req.body.attendance_date;

    if (!attendanceDate) {
      return res
        .status(400)
        .json({
          success: false,

          message:
            "attendance_date is required.",
        });
    }

    const requestedType = String(
      req.body.subject_type || ""
    ).trim().toUpperCase();
    if (
      requestedType &&
      !["ALL", "TRAINEE", "STAFF"].includes(requestedType)
    ) {
      return res.status(400).json({
        success: false,
        message: "subject_type must be ALL, TRAINEE, or STAFF.",
      });
    }
    const subjectType =
      !requestedType || requestedType === "ALL"
        ? null
        : requestedType;

    let biometricSync = null;
    if (attendanceDate === getPakistanDate()) {
      biometricSync =
        await syncTransactionsForAttendanceDate(attendanceDate);

      if (
        Number(biometricSync.failed || 0) > 0 ||
        biometricSync.complete !== true
      ) {
        return res.status(409).json({
          success: false,
          message:
            "BioTime transaction sync is incomplete. Attendance was not recalculated, so no Present/Absent results were guessed.",
          data: {
            biometric_sync: biometricSync,
          },
        });
      }
    }

    const result =
      await processAttendanceDate({
        attendanceDate,
        subjectType,
      });

    if (biometricSync) {
      result.biometric_sync = {
        attempted: true,
        success: true,
        received: biometricSync.received,
        synced: biometricSync.synced,
        failed: biometricSync.failed,
      };
    }

    return res.json({
      success: true,

      message:
        result.failed > 0
          ? "Attendance processed with some ambiguous/failed records."
          : "Attendance processed successfully.",

      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| LIST
|--------------------------------------------------------------------------
*/

async function listAttendance(
  req,
  res,
  next
) {
  try {
    const attendanceDate =
      req.query.attendance_date;

    if (!attendanceDate) {
      return res
        .status(400)
        .json({
          success: false,

          message:
            "attendance_date is required.",
        });
    }

    const rows =
      await getAttendanceRecords({
        attendanceDate,

        subjectType:
          req.query.subject_type ||
          null,

        sessionType:
          req.query.session_type ||
          null,

        status:
          req.query.status ||
          null,

        timingStatus:
          req.query.timing_status ||
          null,

        manualOnly:
          req.query.manual_only ===
          "1",

        search:
          req.query.search ||
          "",

        courseId:
          req.query.course_id ||
          null,

        platoonId:
          req.query.platoon_id ||
          null,

        categoryId:
          req.query.category_id ||
          null,

        branchId:
          req.query.branch_id ||
          null,
      });

    return res.json({
      success: true,
      data: rows,
    });
  } catch (error) {
    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| SUMMARY
|--------------------------------------------------------------------------
*/

async function attendanceSummary(
  req,
  res,
  next
) {
  try {
    const attendanceDate =
      req.query.attendance_date;

    if (!attendanceDate) {
      return res
        .status(400)
        .json({
          success: false,

          message:
            "attendance_date is required.",
        });
    }

    const result =
      await getSummary(
        attendanceDate,

        req.query.subject_type ||
          null
      );

    return res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  processAttendance,

  listAttendance,

  attendanceSummary,
};