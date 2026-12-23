const {
  pool,
} = require("../config/db");

const {
  getStaffList,
  getStaffById,

  getStaffCategoryById,
  getStaffCategoryByName,
  createStaffCategory,
  updateStaffCategory,
  getStaffCategories,

  getStaffBranchById,
  getStaffBranchByName,
  createStaffBranch,
  updateStaffBranch,
  getStaffBranches,

  createStaff,
  updateStaff,
  softDeleteStaff,

  exemptFromTrainees,
  restoreToTrainees,
} = require("../models/staff.model");

const {
  createOrUpdateZkStaff,
  deleteZkEmployeeByCode,

  syncStaffCategoryToZk,
  syncStaffBranchToZk,
} = require(
  "../integrations/zkbiotime/employeeWrite.service"
);

const {
  getAreas,
} = require(
  "../integrations/zkbiotime/client"
);

const {
  apiPages,
} = require(
  "../integrations/zkbiotime/pagination"
);

const {
  ensureSystemSettingsTable,
} = require(
  "../models/settings.model"
);

const {
  logRequestAudit,
  logBulkAudit,
} = require(
  "../services/audit.service"
);

let staffZkSyncInProgress = false;

/*
|--------------------------------------------------------------------------
| HELPERS
|--------------------------------------------------------------------------
*/

function cleanText(value) {
  if (
    value === undefined ||
    value === null
  ) {
    return null;
  }

  const text =
    String(value).trim();

  return text || null;
}

function dateOnly(value) {
  if (!value) {
    return null;
  }

  if (value instanceof Date) {
    const year =
      value.getFullYear();

    const month =
      String(
        value.getMonth() +
        1
      ).padStart(
        2,
        "0"
      );

    const day =
      String(
        value.getDate()
      ).padStart(
        2,
        "0"
      );

    return `${year}-${month}-${day}`;
  }

  return String(
    value
  )
    .trim()
    .substring(
      0,
      10
    ) ||
    null;
}

/*
|--------------------------------------------------------------------------
| STAFF MASTER MAPPING SAFETY
|--------------------------------------------------------------------------
|
| Category Department / Branch Position kisi Course, Platoon ya doosre
| Staff master ke sath shared ho sakti hai. Rename ke waqt shared ZK master
| ko rename nahi karna. Is case mein local mapping detach karke renamed
| master ke liye nayi / matching safe mapping resolve ki jayegi.
|--------------------------------------------------------------------------
*/

async function isCategoryDepartmentShared(
  category
) {
  const departmentId =
    Number(
      category
        ?.zkbiotime_department_id ||
      0
    ) || null;

  if (!departmentId) {
    return false;
  }

  const [
    courseResult,
    categoryResult,
  ] = await Promise.all([
    pool.query(
      `
        SELECT id
        FROM courses
        WHERE zkbiotime_department_id = ?
        LIMIT 1
      `,
      [departmentId]
    ),

    pool.query(
      `
        SELECT id
        FROM staff_categories
        WHERE zkbiotime_department_id = ?
          AND id <> ?
          AND is_active = 1
        LIMIT 1
      `,
      [
        departmentId,
        category.id,
      ]
    ),
  ]);

  return (
    courseResult[0].length > 0 ||
    categoryResult[0].length > 0
  );
}

function getStaffOnlyDepartmentCategory(category) {
  const categoryName = cleanText(category.category_name);

  return {
    ...category,
    category_name: `PTS Staff - ${categoryName} (${category.id})`,
    zkbiotime_department_id: null,
    zkbiotime_dept_code: null,
  };
}

async function isBranchPositionShared(
  branch
) {
  const positionId =
    Number(
      branch
        ?.zkbiotime_position_id ||
      0
    ) || null;

  if (!positionId) {
    return false;
  }

  const [
    platoonResult,
    branchResult,
  ] = await Promise.all([
    pool.query(
      `
        SELECT id
        FROM platoons
        WHERE zkbiotime_position_id = ?
        LIMIT 1
      `,
      [positionId]
    ),

    pool.query(
      `
        SELECT id
        FROM staff_branches
        WHERE zkbiotime_position_id = ?
          AND id <> ?
          AND is_active = 1
        LIMIT 1
      `,
      [
        positionId,
        branch.id,
      ]
    ),
  ]);

  return (
    platoonResult[0].length > 0 ||
    branchResult[0].length > 0
  );
}

async function resyncStaffForCategory(
  category
) {
  const [rows] =
    await pool.query(
      `
        SELECT id
        FROM staff
        WHERE category_id = ?
          AND is_deleted = 0
        ORDER BY id
      `,
      [category.id]
    );

  const results = [];

  for (const row of rows) {
    try {
      const staff =
        await getStaffById(
          row.id
        );

      if (!staff) {
        continue;
      }

      const branch =
        staff.branch_id
          ? await getStaffBranchById(
              staff.branch_id
            )
          : null;

      const result =
        await createOrUpdateZkStaff({
          staff,
          category,
          branch,
        });

      results.push({
        id: staff.id,
        employee_id:
          staff.employee_id,
        success: true,
        action:
          result?.action ||
          null,
      });
    } catch (error) {
      results.push({
        id: row.id,
        success: false,
        error:
          error.message,
      });
    }
  }

  return {
    total:
      rows.length,
    synced:
      results.filter(
        (item) =>
          item.success
      ).length,
    failed:
      results.filter(
        (item) =>
          !item.success
      ).length,
    failed_records:
      results.filter(
        (item) =>
          !item.success
      ),
  };
}

async function resyncStaffForBranch(
  branch
) {
  const [rows] =
    await pool.query(
      `
        SELECT id
        FROM staff
        WHERE branch_id = ?
          AND is_deleted = 0
        ORDER BY id
      `,
      [branch.id]
    );

  const results = [];

  for (const row of rows) {
    try {
      const staff =
        await getStaffById(
          row.id
        );

      if (!staff) {
        continue;
      }

      const category =
        await getStaffCategoryById(
          staff.category_id
        );

      if (!category) {
        throw new Error(
          "Staff Category could not be resolved."
        );
      }

      const result =
        await createOrUpdateZkStaff({
          staff,
          category,
          branch,
        });

      results.push({
        id: staff.id,
        employee_id:
          staff.employee_id,
        success: true,
        action:
          result?.action ||
          null,
      });
    } catch (error) {
      results.push({
        id: row.id,
        success: false,
        error:
          error.message,
      });
    }
  }

  return {
    total:
      rows.length,
    synced:
      results.filter(
        (item) =>
          item.success
      ).length,
    failed:
      results.filter(
        (item) =>
          !item.success
      ).length,
    failed_records:
      results.filter(
        (item) =>
          !item.success
      ),
  };
}

/*
|--------------------------------------------------------------------------
| AUDIT SNAPSHOT
|--------------------------------------------------------------------------
|
| Same keys old/new mein use hon gi taake Audit Logs exact field changes
| show kar saken.
|
|--------------------------------------------------------------------------
*/

function buildStaffAuditState(
  record
) {
  if (!record) {
    return null;
  }

  return {
    employee_id:
      record.employee_id ||
      null,

    belt_no:
      record.belt_no ||
      null,

    first_name:
      record.first_name ||
      null,

    last_name:
      record.last_name ||
      null,

    father_name:
      record.father_name ||
      null,

    cnic:
      record.cnic ||
      null,

    phone:
      record.phone ||
      null,

    email:
      record.email ||
      null,

    address:
      record.address ||
      null,

    category_id:
      record.category_id ||
      null,

    category_name:
      record.category_name ||
      null,

    branch_id:
      record.branch_id ||
      null,

    branch_name:
      record.branch_name ||
      null,

    designation:
      record.designation ||
      null,

    joining_date:
      dateOnly(
        record.joining_date
      ),

    status:
      record.status ||
      null,

    remarks:
      record.remarks ||
      null,

    is_deleted:
      Boolean(
        record.is_deleted
      ),
  };
}

/*
|--------------------------------------------------------------------------
| LIST STAFF
|--------------------------------------------------------------------------
*/

async function listStaff(
  req,
  res,
  next
) {
  try {
    const page =
      Number(
        req.query.page || 1
      );

    const pageSize =
      Number(
        req.query.page_size ||
        25
      );

    if (
      !Number.isInteger(page) ||
      page < 1
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "page must be a positive integer.",
        });
    }

    if (
      !Number.isInteger(
        pageSize
      ) ||
      pageSize < 1 ||
      pageSize > 100
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "page_size must be between 1 and 100.",
        });
    }

    const result =
      await getStaffList({
        search:
          req.query.search ||
          "",

        categoryId:
          req.query.category_id ||
          null,

        branchId:
          req.query.branch_id ||
          null,

        status:
          req.query.status ||
          null,

        page,
        pageSize,
      });

    return res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| SINGLE STAFF
|--------------------------------------------------------------------------
*/

async function getStaff(
  req,
  res,
  next
) {
  try {
    const id =
      Number(req.params.id);

    if (
      !Number.isInteger(id) ||
      id < 1
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Invalid staff ID.",
        });
    }

    const staff =
      await getStaffById(id);

    if (!staff) {
      return res
        .status(404)
        .json({
          success: false,
          message:
            "Staff member not found.",
        });
    }

    return res.json({
      success: true,
      data: staff,
    });
  } catch (error) {
    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| CATEGORIES
|--------------------------------------------------------------------------
*/

async function listStaffCategories(
  req,
  res,
  next
) {
  try {
    const rows =
      await getStaffCategories();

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
| MANUAL ADD CATEGORY
|--------------------------------------------------------------------------
*/

async function addStaffCategory(
  req,
  res,
  next
) {
  try {
    const categoryName =
      cleanText(
        req.body.category_name
      );

    if (!categoryName) {
      return res
        .status(400)
        .json({
          success: false,

          message:
            "Staff Category Name is required.",
        });
    }

    const existing =
      await getStaffCategoryByName(
        categoryName
      );

    if (existing) {
      return res
        .status(409)
        .json({
          success: false,

          message:
            "This Staff Category already exists.",

          data:
            existing,
        });
    }

    let category =
      await createStaffCategory({
        category_name:
          categoryName,
      });

    let zkSync = {
      status:
        "PENDING",
    };

    const connection =
      await pool.getConnection();

    try {
      await connection.beginTransaction();

      const department =
        await syncStaffCategoryToZk(
          category,
          connection
        );

      await connection.commit();

      zkSync = {
        status:
          "SYNCED",

        department_id:
          department?.id ||
          null,
      };
    } catch (error) {
      try {
        await connection.rollback();
      } catch (_) {
        // ignore
      }

      zkSync = {
        status:
          "PENDING",

        message:
          error.message,
      };
    } finally {
      connection.release();
    }

    category =
      await getStaffCategoryById(
        category.id
      );

    await logRequestAudit(
      req,
      {
        action:
          "CREATE",

        module:
          "STAFF_CATEGORY",

        recordId:
          category.id,

        description:
          `Staff Category ${categoryName} created. ZKBioTime: ${zkSync.status}.`,

        oldData:
          null,

        newData: {
          id:
            category.id,

          category_name:
            category.category_name ||
            categoryName,
        },
      }
    );

    return res
      .status(201)
      .json({
        success: true,

        message:
          "Staff Category created successfully.",

        data:
          category,

        zkbiotime:
          zkSync,
      });
  } catch (error) {
    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| EDIT CATEGORY
|--------------------------------------------------------------------------
*/

async function editStaffCategory(
  req,
  res,
  next
) {
  try {
    const id =
      Number(
        req.params.id
      );

    if (
      !Number.isInteger(id) ||
      id < 1
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Invalid Staff Category ID.",
        });
    }

    const categoryName =
      cleanText(
        req.body.category_name
      );

    if (!categoryName) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Staff Category Name is required.",
        });
    }

    const existing =
      await getStaffCategoryById(
        id
      );

    if (!existing) {
      return res
        .status(404)
        .json({
          success: false,
          message:
            "Staff Category not found.",
        });
    }

    const duplicate =
      await getStaffCategoryByName(
        categoryName
      );

    if (
      duplicate &&
      Number(duplicate.id) !==
        id
    ) {
      return res
        .status(409)
        .json({
          success: false,
          message:
            "This Staff Category already exists.",
          data:
            duplicate,
        });
    }

    const oldDepartmentId =
      Number(
        existing
          .zkbiotime_department_id ||
        0
      ) || null;

    const sharedMapping =
      await isCategoryDepartmentShared(
        existing
      );

    await updateStaffCategory(
      id,
      {
        category_name:
          categoryName,
      }
    );

    if (
      sharedMapping &&
      oldDepartmentId
    ) {
      await pool.query(
        `
          UPDATE staff_categories
          SET
            zkbiotime_department_id = NULL,
            zkbiotime_dept_code = NULL
          WHERE id = ?
        `,
        [id]
      );
    }

    let category =
      await getStaffCategoryById(
        id
      );

    let zkSync = {
      status:
        "PENDING",
    };

    const connection =
      await pool.getConnection();

    try {
      await connection.beginTransaction();

      const department =
        await syncStaffCategoryToZk(
          category,
          connection
        );

      await connection.commit();

      zkSync = {
        status:
          "SYNCED",
        department_id:
          department?.id ||
          null,
        shared_mapping_detached:
          sharedMapping,
      };
    } catch (error) {
      try {
        await connection.rollback();
      } catch (_) {
        // ignore
      }

      zkSync = {
        status:
          "PENDING",
        message:
          error.message,
        shared_mapping_detached:
          sharedMapping,
      };
    } finally {
      connection.release();
    }

    category =
      await getStaffCategoryById(
        id
      );

    const newDepartmentId =
      Number(
        category
          ?.zkbiotime_department_id ||
        0
      ) || null;

    let staffSync = null;

    if (
      newDepartmentId &&
      newDepartmentId !==
        oldDepartmentId
    ) {
      staffSync =
        await resyncStaffForCategory(
          category
        );
    }

    await logRequestAudit(
      req,
      {
        action:
          "UPDATE",
        module:
          "STAFF_CATEGORY",
        recordId:
          id,
        description:
          `Staff Category ${existing.category_name} renamed to ${categoryName}. ZKBioTime: ${zkSync.status}.`,
        oldData:
          existing,
        newData:
          category,
      }
    );

    return res.json({
      success: true,
      message:
        "Staff Category updated successfully.",
      data:
        category,
      zkbiotime:
        zkSync,
      staff_sync:
        staffSync,
    });
  } catch (error) {
    if (
      error.code ===
      "ER_DUP_ENTRY"
    ) {
      return res
        .status(409)
        .json({
          success: false,
          message:
            "This Staff Category already exists.",
        });
    }

    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| BRANCHES
|--------------------------------------------------------------------------
*/

async function listStaffBranches(
  req,
  res,
  next
) {
  try {
    const rows =
      await getStaffBranches();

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
| MANUAL ADD BRANCH
|--------------------------------------------------------------------------
*/

async function addStaffBranch(
  req,
  res,
  next
) {
  try {
    const branchName =
      cleanText(
        req.body.branch_name
      );

    if (!branchName) {
      return res
        .status(400)
        .json({
          success: false,

          message:
            "Branch / Posting Place is required.",
        });
    }

    const existing =
      await getStaffBranchByName(
        branchName
      );

    if (existing) {
      return res
        .status(409)
        .json({
          success: false,

          message:
            "This Branch / Posting Place already exists.",

          data:
            existing,
        });
    }

    let branch =
      await createStaffBranch({
        branch_name:
          branchName,
      });

    let zkSync = {
      status:
        "PENDING",
    };

    const connection =
      await pool.getConnection();

    try {
      await connection.beginTransaction();

      const position =
        await syncStaffBranchToZk(
          branch,
          connection
        );

      await connection.commit();

      zkSync = {
        status:
          "SYNCED",

        position_id:
          position?.id ||
          null,
      };
    } catch (error) {
      try {
        await connection.rollback();
      } catch (_) {
        // ignore
      }

      zkSync = {
        status:
          "PENDING",

        message:
          error.message,
      };
    } finally {
      connection.release();
    }

    branch =
      await getStaffBranchById(
        branch.id
      );

    await logRequestAudit(
      req,
      {
        action:
          "CREATE",

        module:
          "STAFF_BRANCH",

        recordId:
          branch.id,

        description:
          `Staff Branch / Posting Place ${branchName} created. ZKBioTime: ${zkSync.status}.`,

        oldData:
          null,

        newData: {
          id:
            branch.id,

          branch_name:
            branch.branch_name ||
            branchName,
        },
      }
    );

    return res
      .status(201)
      .json({
        success: true,

        message:
          "Branch / Posting Place created successfully.",

        data:
          branch,

        zkbiotime:
          zkSync,
      });
  } catch (error) {
    if (
      error.code ===
      "ER_DUP_ENTRY"
    ) {
      return res
        .status(409)
        .json({
          success: false,
          message:
            "This Branch / Posting Place already exists.",
        });
    }

    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| EDIT BRANCH / POSTING PLACE
|--------------------------------------------------------------------------
*/

async function editStaffBranch(
  req,
  res,
  next
) {
  try {
    const id =
      Number(
        req.params.id
      );

    if (
      !Number.isInteger(id) ||
      id < 1
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Invalid Branch / Posting Place ID.",
        });
    }

    const branchName =
      cleanText(
        req.body.branch_name
      );

    if (!branchName) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Branch / Posting Place is required.",
        });
    }

    const existing =
      await getStaffBranchById(
        id
      );

    if (!existing) {
      return res
        .status(404)
        .json({
          success: false,
          message:
            "Branch / Posting Place not found.",
        });
    }

    const duplicate =
      await getStaffBranchByName(
        branchName
      );

    if (
      duplicate &&
      Number(duplicate.id) !==
        id
    ) {
      return res
        .status(409)
        .json({
          success: false,
          message:
            "This Branch / Posting Place already exists.",
          data:
            duplicate,
        });
    }

    const oldPositionId =
      Number(
        existing
          .zkbiotime_position_id ||
        0
      ) || null;

    const sharedMapping =
      await isBranchPositionShared(
        existing
      );

    await updateStaffBranch(
      id,
      {
        branch_name:
          branchName,
      }
    );

    if (
      sharedMapping &&
      oldPositionId
    ) {
      await pool.query(
        `
          UPDATE staff_branches
          SET
            zkbiotime_position_id = NULL
          WHERE id = ?
        `,
        [id]
      );
    }

    let branch =
      await getStaffBranchById(
        id
      );

    let zkSync = {
      status:
        "PENDING",
    };

    const connection =
      await pool.getConnection();

    try {
      await connection.beginTransaction();

      const position =
        await syncStaffBranchToZk(
          branch,
          connection
        );

      await connection.commit();

      const resolvedName =
        cleanText(
          position
            ?.position_name ||
          position
            ?.name
        );

      const nameMatches =
        resolvedName &&
        resolvedName.toLowerCase() ===
          branchName.toLowerCase();

      zkSync = {
        status:
          position?.id &&
          nameMatches
            ? "SYNCED"
            : "PENDING",
        position_id:
          position?.id ||
          null,
        shared_mapping_detached:
          sharedMapping,
        ...(
          position?.id &&
          !nameMatches
            ? {
                message:
                  "Branch updated in PTS, but ZKBioTime Position name update is pending.",
              }
            : {}
        ),
      };
    } catch (error) {
      try {
        await connection.rollback();
      } catch (_) {
        // ignore
      }

      zkSync = {
        status:
          "PENDING",
        message:
          error.message,
        shared_mapping_detached:
          sharedMapping,
      };
    } finally {
      connection.release();
    }

    branch =
      await getStaffBranchById(
        id
      );

    const newPositionId =
      Number(
        branch
          ?.zkbiotime_position_id ||
        0
      ) || null;

    let staffSync = null;

    if (
      newPositionId &&
      newPositionId !==
        oldPositionId
    ) {
      staffSync =
        await resyncStaffForBranch(
          branch
        );
    }

    await logRequestAudit(
      req,
      {
        action:
          "UPDATE",
        module:
          "STAFF_BRANCH",
        recordId:
          id,
        description:
          `Staff Branch / Posting Place ${existing.branch_name} renamed to ${branchName}. ZKBioTime: ${zkSync.status}.`,
        oldData:
          existing,
        newData:
          branch,
      }
    );

    return res.json({
      success: true,
      message:
        "Branch / Posting Place updated successfully.",
      data:
        branch,
      zkbiotime:
        zkSync,
      staff_sync:
        staffSync,
    });
  } catch (error) {
    if (
      error.code ===
      "ER_DUP_ENTRY"
    ) {
      return res
        .status(409)
        .json({
          success: false,
          message:
            "This Branch / Posting Place already exists.",
        });
    }

    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| ADD STAFF
|--------------------------------------------------------------------------
*/

async function addStaff(
  req,
  res,
  next
) {
  try {
    const data =
      req.body;

    const employeeId =
      cleanText(
        data.employee_id
      );

    if (!employeeId) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Employee ID is required.",
        });
    }

    const categoryId =
      Number(
        data.category_id
      );

    if (!categoryId) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Staff Category is required.",
        });
    }

    const category =
      await getStaffCategoryById(
        categoryId
      );

    if (!category) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Selected Staff Category does not exist.",
        });
    }

    let branch = null;

    if (data.branch_id) {
      branch =
        await getStaffBranchById(
          data.branch_id
        );

      if (!branch) {
        return res
          .status(400)
          .json({
            success: false,
            message:
              "Selected Branch / Posting Place does not exist.",
          });
      }
    }

    const staff =
      await createStaff({
        employee_id:
          employeeId,

        belt_no:
          cleanText(
            data.belt_no
          ),

        first_name:
          cleanText(
            data.first_name
          ),

        last_name:
          cleanText(
            data.last_name
          ),

        father_name:
          cleanText(
            data.father_name
          ),

        cnic:
          cleanText(
            data.cnic
          ),

        phone:
          cleanText(
            data.phone
          ),

        email:
          cleanText(
            data.email
          ),

        address:
          cleanText(
            data.address
          ),

        category_id:
          category.id,

        branch_id:
          branch?.id ||
          null,

        designation:
          cleanText(
            data.designation
          ),

        joining_date:
          data.joining_date ||
          null,

        status:
          data.status ||
          "ACTIVE",

        remarks:
          cleanText(
            data.remarks
          ),
      });

    await exemptFromTrainees(
      employeeId
    );

    let zkSync = {
      status:
        "PENDING",
    };

    try {
      const result =
        await createOrUpdateZkStaff({
          staff,
          category,
          branch,
        });

      zkSync = {
        status:
          "SYNCED",

        action:
          result.action,

        zkteco_employee_id:
          result.zkteco_employee_id ||
          null,
      };
    } catch (error) {
      zkSync = {
        status:
          "PENDING",

        message:
          error.message,
      };
    }

    const latestStaff =
      await getStaffById(
        staff.id
      );

    await logRequestAudit(
      req,
      {
        action:
          "CREATE",

        module:
          "STAFF",

        recordId:
          staff.id,

        description:
          `Staff ${employeeId} added. ZKBioTime: ${zkSync.status}.`,

        oldData:
          null,

        newData:
          buildStaffAuditState(
            latestStaff ||
            staff
          ),
      }
    );

    return res
      .status(201)
      .json({
        success: true,

        data:
          latestStaff ||
          staff,

        zkbiotime:
          zkSync,
      });
  } catch (error) {
    if (
      error.code ===
      "ER_DUP_ENTRY"
    ) {
      return res
        .status(409)
        .json({
          success: false,

          message:
            "Employee ID or CNIC already exists in PTS Staff.",
        });
    }

    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| EDIT STAFF
|--------------------------------------------------------------------------
*/

async function editStaff(
  req,
  res,
  next
) {
  try {
    const id =
      Number(req.params.id);

    if (
      !Number.isInteger(id) ||
      id < 1
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Invalid staff ID.",
        });
    }

    const existing =
      await getStaffById(id);

    if (!existing) {
      return res
        .status(404)
        .json({
          success: false,
          message:
            "Staff member not found.",
        });
    }

    const data =
      req.body;

    if (
      data.employee_id &&
      String(
        data.employee_id
      ).trim() !==
        String(
          existing.employee_id
        ).trim()
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Employee ID cannot be changed after creation.",
        });
    }

    const categoryId =
      Number(
        data.category_id ||
        existing.category_id
      );

    const category =
      await getStaffCategoryById(
        categoryId
      );

    if (!category) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Selected Staff Category does not exist.",
        });
    }

    let branch = null;

    if (
      data.branch_id !==
      undefined
    ) {
      if (data.branch_id) {
        branch =
          await getStaffBranchById(
            data.branch_id
          );

        if (!branch) {
          return res
            .status(400)
            .json({
              success: false,

              message:
                "Selected Branch / Posting Place does not exist.",
            });
        }
      }
    } else if (
      existing.branch_id
    ) {
      branch =
        await getStaffBranchById(
          existing.branch_id
        );
    }

    const staff =
      await updateStaff(
        id,
        {
          belt_no:
            data.belt_no !==
            undefined
              ? cleanText(
                  data.belt_no
                )
              : existing.belt_no,

          first_name:
            data.first_name !==
            undefined
              ? cleanText(
                  data.first_name
                )
              : existing.first_name,

          last_name:
            data.last_name !==
            undefined
              ? cleanText(
                  data.last_name
                )
              : existing.last_name,

          father_name:
            data.father_name !==
            undefined
              ? cleanText(
                  data.father_name
                )
              : existing.father_name,

          cnic:
            data.cnic !==
            undefined
              ? cleanText(
                  data.cnic
                )
              : existing.cnic,

          phone:
            data.phone !==
            undefined
              ? cleanText(
                  data.phone
                )
              : existing.phone,

          email:
            data.email !==
            undefined
              ? cleanText(
                  data.email
                )
              : existing.email,

          address:
            data.address !==
            undefined
              ? cleanText(
                  data.address
                )
              : existing.address,

          category_id:
            category.id,

          branch_id:
            branch?.id ||
            null,

          designation:
            data.designation !==
            undefined
              ? cleanText(
                  data.designation
                )
              : existing.designation,

          joining_date:
            data.joining_date !==
            undefined
              ? data.joining_date ||
                null
              : existing.joining_date,

          status:
            data.status ||
            existing.status,

          remarks:
            data.remarks !==
            undefined
              ? cleanText(
                  data.remarks
                )
              : existing.remarks,
        }
      );

    await exemptFromTrainees(
      existing.employee_id
    );

    let zkSync = {
      status:
        "PENDING",
    };

    try {
      const result =
        await createOrUpdateZkStaff({
          staff,
          category,
          branch,
        });

      zkSync = {
        status:
          "SYNCED",

        action:
          result.action,

        zkteco_employee_id:
          result.zkteco_employee_id ||
          null,
      };
    } catch (error) {
      zkSync = {
        status:
          "PENDING",

        message:
          error.message,
      };
    }

    const latestStaff =
      await getStaffById(
        id
      );

    await logRequestAudit(
      req,
      {
        action:
          "UPDATE",

        module:
          "STAFF",

        recordId:
          id,

        description:
          `Staff ${existing.employee_id} updated. ZKBioTime: ${zkSync.status}.`,

        oldData:
          buildStaffAuditState(
            existing
          ),

        newData:
          buildStaffAuditState(
            latestStaff ||
            staff
          ),
      }
    );

    return res.json({
      success: true,

      data:
        latestStaff ||
        staff,

      zkbiotime:
        zkSync,
    });
  } catch (error) {
    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| DELETE
|--------------------------------------------------------------------------
*/

async function deleteStaff(
  req,
  res,
  next
) {
  try {
    const id =
      Number(req.params.id);

    if (
      !Number.isInteger(
        id
      ) ||
      id < 1
    ) {
      return res
        .status(400)
        .json({
          success:
            false,

          message:
            "Invalid staff ID.",
        });
    }

    const existing =
      await getStaffById(id);

    if (!existing) {
      return res
        .status(404)
        .json({
          success: false,
          message:
            "Staff member not found.",
        });
    }

    let zkDelete;

    try {
      const result =
        await deleteZkEmployeeByCode(
          existing.employee_id,
          {
            zktecoEmpId:
              existing.zkteco_emp_id ||
              null,
          }
        );

      zkDelete = {
        status:
          "SYNCED",

        action:
          result.action,

        zkteco_employee_id:
          result.employee_id ||
          null,
      };
    } catch (error) {
      return res
        .status(502)
        .json({
          success: false,

          message:
            "ZKBioTime employee delete failed. PTS Staff record was not deleted.",

          error:
            error.message,
        });
    }

    const deleted =
      await softDeleteStaff(
        id,
        req.user?.id ||
          null
      );

    if (!deleted) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "Staff member could not be deleted.",
        });
    }

    await restoreToTrainees(
      existing.employee_id
    );

    const oldAuditState =
      buildStaffAuditState(
        existing
      );

    await logRequestAudit(
      req,
      {
        action:
          "DELETE",

        module:
          "STAFF",

        recordId:
          id,

        description:
          `Staff ${existing.employee_id} deleted from PTS Staff and ZKBioTime.`,

        oldData:
          oldAuditState,

        newData: {
          ...oldAuditState,

          is_deleted:
            true,
        },
      }
    );

    return res.json({
      success: true,

      message:
        "Staff deleted successfully.",

      zkbiotime:
        zkDelete,
    });
  } catch (error) {
    return next(error);
  }
}

/*
|--------------------------------------------------------------------------
| SYNC CATEGORIES
|--------------------------------------------------------------------------
*/

async function syncStaffMasters(
  req,
  res,
  next
) {
  try {
    const categories =
      await getStaffCategories();

    const results = [];

    for (
      const category
      of categories
    ) {
      const connection =
        await pool.getConnection();

      try {
        await connection.beginTransaction();

        const department =
          await syncStaffCategoryToZk(
            category,
            connection
          );

        await connection.commit();

        results.push({
          category_id:
            category.id,

          category_name:
            category.category_name,

          status:
            "SYNCED",

          zk_department_id:
            department?.id ||
            null,
        });
      } catch (error) {
        try {
          await connection.rollback();
        } catch (_) {
          // ignore
        }

        results.push({
          category_id:
            category.id,

          category_name:
            category.category_name,

          status:
            "FAILED",

          error:
            error.message,
        });
      } finally {
        connection.release();
      }
    }

    const syncedCount =
      results.filter(
        (item) =>
          item.status ===
          "SYNCED"
      ).length;

    const failedCount =
      results.length -
      syncedCount;

    await logBulkAudit(
      req,
      {
        action:
          "SYNC",

        module:
          "STAFF_MASTER",

        description:
          "Staff Categories synchronized with ZKBioTime.",

        summary: {
          total:
            results.length,

          synced:
            syncedCount,

          failed:
            failedCount,
        },
      }
    );

    return res.json({
      success: true,
      data: results,
    });
  } catch (error) {
    return next(error);
  }
}

async function loadZkAreas() {
  const rows = [];
  for await (const page of apiPages(getAreas, {}, 100)) {
    rows.push(...page.rows);
  }

  return rows
    .map((area) => ({
      id: Number(area?.id ?? area?.pk),
      name: cleanText(
        area?.area_name ?? area?.name ?? area?.alias
      ),
    }))
    .filter(
      (area) => Number.isInteger(area.id) && area.id > 0
    );
}

async function listStaffZkAreas(req, res, next) {
  try {
    const [areas, [settings]] = await Promise.all([
      loadZkAreas(),
      (async () => {
        await ensureSystemSettingsTable();
        return pool.query(
          `SELECT setting_value
           FROM system_settings
           WHERE setting_key = 'zkbiotime_default_area_id'
           LIMIT 1`
        );
      })(),
    ]);

    return res.json({
      success: true,
      data: {
        areas,
        default_area_id: Number(settings?.[0]?.setting_value) || null,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function syncAllStaffToZk(req, res, next) {
  if (staffZkSyncInProgress) {
    return res.status(409).json({
      success: false,
      message: "A PTS Staff to ZKBioTime synchronization is already running.",
    });
  }

  staffZkSyncInProgress = true;

  try {
    const areaId = Number(req.body?.area_id);
    if (!Number.isInteger(areaId) || areaId < 1) {
      return res.status(400).json({
        success: false,
        message: "Select a valid ZKBioTime Area.",
      });
    }

    const areas = await loadZkAreas();
    const area = areas.find((item) => item.id === areaId);
    if (!area) {
      return res.status(400).json({
        success: false,
        message: "The selected Area was not found in ZKBioTime.",
      });
    }

    await ensureSystemSettingsTable();
    await pool.query(
      `INSERT INTO system_settings
         (setting_key, setting_value, description, updated_by)
       VALUES
         ('zkbiotime_default_area_id', ?, 'Default BioTime Area for PTS Staff', ?)
       ON DUPLICATE KEY UPDATE
         setting_value = VALUES(setting_value),
         description = VALUES(description),
         updated_by = VALUES(updated_by)`,
      [String(areaId), req.user?.id || null]
    );

    const [
      [staffRows],
      [traineeRows],
      [courseRows],
      [platoonRows],
    ] = await Promise.all([
      pool.query(
        `SELECT
           s.*,
           sc.category_name,
           sc.zkbiotime_department_id,
           sc.zkbiotime_dept_code,
           sb.branch_name,
           sb.zkbiotime_position_id
         FROM staff s
         LEFT JOIN staff_categories sc ON sc.id = s.category_id
         LEFT JOIN staff_branches sb ON sb.id = s.branch_id
         WHERE s.is_deleted = 0
         ORDER BY s.id`
      ),
      pool.query(
        `SELECT employee_id, zkteco_emp_code
         FROM trainees
         WHERE is_deleted = 0`
      ),
      pool.query(
        `SELECT DISTINCT zkbiotime_department_id
         FROM courses
         WHERE zkbiotime_department_id IS NOT NULL`
      ),
      pool.query(
        `SELECT DISTINCT zkbiotime_position_id
         FROM platoons
         WHERE zkbiotime_position_id IS NOT NULL`
      ),
    ]);

    const traineeCodes = new Set(
      traineeRows
        .flatMap((row) => [row.employee_id, row.zkteco_emp_code])
        .map((value) => String(value || "").trim().toUpperCase())
        .filter(Boolean)
    );
    const courseDepartmentIds = new Set(
      courseRows.map((row) => String(row.zkbiotime_department_id))
    );
    const platoonPositionIds = new Set(
      platoonRows.map((row) => String(row.zkbiotime_position_id))
    );
    const categoryCache = new Map();
    const branchCache = new Map();
    const results = [];

    async function resolveMaster(cache, key, resolve) {
      if (!cache.has(key)) {
        try {
          cache.set(key, { value: await resolve() });
        } catch (error) {
          cache.set(key, { error: error.message });
        }
      }

      const cached = cache.get(key);
      if (cached.error) {
        throw new Error(cached.error);
      }
      return cached.value;
    }

    for (const staff of staffRows) {
      const employeeId = cleanText(staff.employee_id);
      const result = {
        staff_id: Number(staff.id),
        employee_id: employeeId,
      };

      if (!employeeId) {
        results.push({
          ...result,
          status: "FAILED",
          error: "PTS Staff record has no Employee ID.",
        });
        continue;
      }

      if (traineeCodes.has(employeeId.toUpperCase())) {
        results.push({
          ...result,
          status: "CONFLICT",
          error: "Employee ID is also assigned to an active Trainee; no ZKBioTime change was made.",
        });
        continue;
      }

      if (!staff.category_id || !staff.category_name) {
        results.push({
          ...result,
          status: "FAILED",
          error: "A Staff Category is required before ZKBioTime synchronization.",
        });
        continue;
      }

      try {
        const category = {
          id: Number(staff.category_id),
          category_name: staff.category_name,
          zkbiotime_department_id: staff.zkbiotime_department_id,
          zkbiotime_dept_code: staff.zkbiotime_dept_code,
        };
        const branch = staff.branch_id
          ? {
              id: Number(staff.branch_id),
              branch_name: staff.branch_name,
              zkbiotime_position_id: staff.zkbiotime_position_id,
            }
          : null;

        const department = await resolveMaster(
          categoryCache,
          category.id,
          async () => {
            const connection = await pool.getConnection();
            try {
              await connection.beginTransaction();
              const sharedMapping = await isCategoryDepartmentShared(category);
              const categoryToSync = sharedMapping
                ? getStaffOnlyDepartmentCategory(category)
                : category;
              let resolved = await syncStaffCategoryToZk(
                categoryToSync,
                connection
              );
              if (!resolved?.id) {
                throw new Error("ZKBioTime Department could not be resolved.");
              }
              if (courseDepartmentIds.has(String(resolved.id))) {
                resolved = await syncStaffCategoryToZk(
                  getStaffOnlyDepartmentCategory(category),
                  connection
                );
              }
              if (!resolved?.id) {
                throw new Error(
                  "A dedicated ZKBioTime Department could not be resolved for Staff."
                );
              }
              if (courseDepartmentIds.has(String(resolved.id))) {
                throw new Error(
                  "The dedicated Staff Department is already used by a PTS Course; no Staff were sent under that mapping."
                );
              }
              if (
                await isCategoryDepartmentShared({
                  ...category,
                  zkbiotime_department_id: resolved.id,
                })
              ) {
                throw new Error(
                  "The Staff Department is shared by another PTS group; no Staff were sent under that mapping."
                );
              }
              await connection.commit();
              return resolved;
            } catch (error) {
              try {
                await connection.rollback();
              } catch (_) {
                // Preserve the original mapping error.
              }
              throw error;
            } finally {
              connection.release();
            }
          }
        );

        let position = null;
        if (branch) {
          position = await resolveMaster(
            branchCache,
            branch.id,
            async () => {
              if (await isBranchPositionShared(branch)) {
                throw new Error(
                  "Staff Branch shares its ZKBioTime Position with another PTS group; mapping was not changed."
                );
              }

              const connection = await pool.getConnection();
              try {
                await connection.beginTransaction();
                const resolved = await syncStaffBranchToZk(
                  branch,
                  connection
                );
                if (!resolved?.id) {
                  throw new Error("ZKBioTime Position could not be resolved.");
                }
                if (platoonPositionIds.has(String(resolved.id))) {
                  await connection.query(
                    `UPDATE staff_branches
                     SET zkbiotime_position_id = NULL
                     WHERE id = ?`,
                    [branch.id]
                  );
                  throw new Error(
                    "Staff Branch resolves to a Position used by a PTS Platoon; no Staff were sent under that mapping."
                  );
                }
                await connection.commit();
                return resolved;
              } catch (error) {
                try {
                  await connection.rollback();
                } catch (_) {
                  // Preserve the original mapping error.
                }
                throw error;
              } finally {
                connection.release();
              }
            }
          );
        }

        const synced = await createOrUpdateZkStaff({
          staff,
          category,
          branch,
          mappedDepartment: department,
          mappedPosition: position,
          defaultAreaId: areaId,
        });

        results.push({
          ...result,
          status: "SYNCED",
          action: synced.action,
          zkteco_employee_id: synced.zkteco_employee_id,
        });
      } catch (error) {
        results.push({
          ...result,
          status: "FAILED",
          error: error.message,
        });
      }
    }

    const synced = results.filter((item) => item.status === "SYNCED");
    const failed = results.filter((item) => item.status === "FAILED");
    const conflicts = results.filter((item) => item.status === "CONFLICT");
    const summary = {
      total: staffRows.length,
      created: synced.filter((item) => item.action === "CREATED").length,
      updated: synced.filter((item) => item.action === "UPDATED").length,
      synced: synced.length,
      failed: failed.length,
      conflicts: conflicts.length,
      area_id: areaId,
      area_name: area.name,
      results,
    };

    await logBulkAudit(req, {
      action: "SYNC",
      module: "STAFF_ZKBIOTIME",
      description: "PTS Staff synchronized to ZKBioTime.",
      summary: {
        total: summary.total,
        created: summary.created,
        updated: summary.updated,
        failed: summary.failed,
        conflicts: summary.conflicts,
        area_id: summary.area_id,
      },
    });

    return res.status(summary.failed || summary.conflicts ? 207 : 200).json({
      success: summary.failed === 0 && summary.conflicts === 0,
      message: `Synced ${summary.synced} of ${summary.total} PTS Staff to ZKBioTime; ${summary.failed} failed and ${summary.conflicts} identity conflicts.`,
      data: summary,
    });
  } catch (error) {
    return next(error);
  } finally {
    staffZkSyncInProgress = false;
  }
}

function validateStaffTransferPayload(payload) {
  if (
    !payload ||
    payload.format !== "pts-staff-transfer" ||
    payload.version !== 1 ||
    !Array.isArray(payload.records) ||
    payload.records.length === 0 ||
    payload.records.length > 5000 ||
    payload.record_count !== payload.records.length
  ) {
    const error = new Error(
      "Invalid Staff transfer file. Export a fresh file from the source PTS site."
    );
    error.status = 400;
    throw error;
  }

  const seenEmployeeIds = new Set();
  const seenCnics = new Set();
  const allowedStatuses = new Set([
    "ACTIVE",
    "ON_LEAVE",
    "OSD",
    "INACTIVE",
  ]);
  const optionalFields = [
    "belt_no",
    "first_name",
    "last_name",
    "father_name",
    "cnic",
    "phone",
    "email",
    "address",
    "branch_name",
    "designation",
    "joining_date",
    "status",
    "remarks",
  ];

  return payload.records.map((record, index) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      const error = new Error(`Invalid Staff record at row ${index + 1}.`);
      error.status = 400;
      throw error;
    }

    const employeeId = cleanText(record.employee_id);
    const categoryName = cleanText(record.category_name);

    if (!employeeId || !categoryName) {
      const error = new Error(
        `Employee ID and Staff Category are required at row ${index + 1}.`
      );
      error.status = 400;
      throw error;
    }

    const employeeIdKey = employeeId.toLowerCase();
    if (seenEmployeeIds.has(employeeIdKey)) {
      const error = new Error(
        `Duplicate Employee ID "${employeeId}" in transfer file. No records were imported.`
      );
      error.status = 400;
      throw error;
    }
    seenEmployeeIds.add(employeeIdKey);

    const providedFields = new Set(
      optionalFields.filter((field) =>
        Object.prototype.hasOwnProperty.call(record, field)
      )
    );
    const cnic = providedFields.has("cnic")
      ? cleanText(record.cnic)
      : undefined;
    if (cnic && seenCnics.has(cnic)) {
      const error = new Error(
        `Duplicate CNIC "${cnic}" in transfer file. No records were imported.`
      );
      error.status = 400;
      throw error;
    }
    if (cnic) seenCnics.add(cnic);

    const status = providedFields.has("status")
      ? cleanText(record.status) || "ACTIVE"
      : undefined;
    if (status && !allowedStatuses.has(status)) {
      const error = new Error(
        `Invalid status "${status}" for Employee ID "${employeeId}".`
      );
      error.status = 400;
      throw error;
    }

    let joiningDate = providedFields.has("joining_date")
      ? cleanText(record.joining_date)
      : undefined;
    if (joiningDate) {
      joiningDate = joiningDate.substring(0, 10);
      const parsedDate = new Date(`${joiningDate}T00:00:00Z`);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(joiningDate) ||
        Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== joiningDate
      ) {
        const error = new Error(
          `Invalid joining date for Employee ID "${employeeId}".`
        );
        error.status = 400;
        throw error;
      }
    }

    return {
      employee_id: employeeId,
      belt_no: providedFields.has("belt_no")
        ? cleanText(record.belt_no)
        : undefined,
      first_name: providedFields.has("first_name")
        ? cleanText(record.first_name)
        : undefined,
      last_name: providedFields.has("last_name")
        ? cleanText(record.last_name)
        : undefined,
      father_name: providedFields.has("father_name")
        ? cleanText(record.father_name)
        : undefined,
      cnic,
      phone: providedFields.has("phone")
        ? cleanText(record.phone)
        : undefined,
      email: providedFields.has("email")
        ? cleanText(record.email)
        : undefined,
      address: providedFields.has("address")
        ? cleanText(record.address)
        : undefined,
      category_name: categoryName,
      branch_name: providedFields.has("branch_name")
        ? cleanText(record.branch_name)
        : undefined,
      designation: providedFields.has("designation")
        ? cleanText(record.designation)
        : undefined,
      joining_date: joiningDate,
      status,
      remarks: providedFields.has("remarks")
        ? cleanText(record.remarks)
        : undefined,
      _providedFields: providedFields,
    };
  });
}

function readStaffTransferFile(req) {
  if (!req.file?.buffer) {
    const error = new Error("Please select a Staff transfer JSON file.");
    error.status = 400;
    throw error;
  }

  let payload;
  try {
    payload = JSON.parse(req.file.buffer.toString("utf8"));
  } catch {
    const error = new Error("The selected file is not valid JSON.");
    error.status = 400;
    throw error;
  }

  return validateStaffTransferPayload(payload);
}

async function exportStaffTransfer(req, res, next) {
  try {
    const [rows] = await pool.query(`
      SELECT
        s.employee_id,
        s.belt_no,
        s.first_name,
        s.last_name,
        s.father_name,
        s.cnic,
        s.phone,
        s.email,
        s.address,
        sc.category_name,
        sb.branch_name,
        s.designation,
        s.joining_date,
        s.status,
        s.remarks
      FROM staff s
      LEFT JOIN staff_categories sc
        ON sc.id = s.category_id
      LEFT JOIN staff_branches sb
        ON sb.id = s.branch_id
      WHERE s.is_deleted = 0
      ORDER BY s.employee_id
    `);

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="pts-staff-transfer.json"'
    );
    return res.json({
      format: "pts-staff-transfer",
      version: 1,
      exported_at: new Date().toISOString(),
      record_count: rows.length,
      records: rows,
    });
  } catch (error) {
    return next(error);
  }
}

async function inspectStaffTransfer(connection, records) {
  const employeeIds = records.map((record) => record.employee_id);
  const cnics = [...new Set(records.map((record) => record.cnic).filter(Boolean))];
  const [existingRows] = await connection.query(
    `
      SELECT id, employee_id, cnic, is_deleted
      FROM staff
      WHERE employee_id IN (?)
      FOR UPDATE
    `,
    [employeeIds]
  );
  const staffByEmployeeId = new Map();
  for (const row of existingRows) {
    const key = String(row.employee_id).toLowerCase();
    if (staffByEmployeeId.has(key)) {
      const error = new Error(
        `Live database has duplicate rows for Employee ID "${row.employee_id}". Resolve that conflict before importing.`
      );
      error.status = 409;
      throw error;
    }
    staffByEmployeeId.set(key, row);
  }

  if (cnics.length) {
    const [cnicRows] = await connection.query(
      `
        SELECT employee_id, cnic
        FROM staff
        WHERE cnic IN (?)
        FOR UPDATE
      `,
      [cnics]
    );
    for (const row of cnicRows) {
      const matchingRecord = records.find(
        (record) => record.cnic === row.cnic
      );
      if (
        matchingRecord &&
        String(row.employee_id).toLowerCase() !==
          matchingRecord.employee_id.toLowerCase()
      ) {
        const error = new Error(
          `CNIC conflict: Employee ID "${matchingRecord.employee_id}" matches a different live staff record. No records were imported.`
        );
        error.status = 409;
        throw error;
      }
    }
  }

  const summary = {
    total: records.length,
    create: 0,
    update: 0,
    restore: 0,
    new_categories: 0,
    new_branches: 0,
  };

  const categoryNames = new Set();
  const branchNames = new Set();
  for (const record of records) {
    const existing = staffByEmployeeId.get(
      record.employee_id.toLowerCase()
    );
    if (!existing) summary.create += 1;
    else if (Number(existing.is_deleted)) summary.restore += 1;
    else summary.update += 1;
    categoryNames.add(record.category_name.toLowerCase());
    if (record.branch_name) {
      branchNames.add(record.branch_name.toLowerCase());
    }
  }

  const [categories] = await connection.query(
    "SELECT id, category_name, is_active FROM staff_categories FOR UPDATE"
  );
  const [branches] = await connection.query(
    "SELECT id, branch_name, is_active FROM staff_branches FOR UPDATE"
  );
  const categoryMap = new Map(
    categories.map((item) => [item.category_name.trim().toLowerCase(), item])
  );
  const branchMap = new Map(
    branches.map((item) => [item.branch_name.trim().toLowerCase(), item])
  );

  for (const name of categoryNames) {
    const existing = categoryMap.get(name);
    if (existing && !Number(existing.is_active)) {
      const error = new Error(
        `Staff Category "${existing.category_name}" is inactive in the live site.`
      );
      error.status = 409;
      throw error;
    }
    if (!existing) summary.new_categories += 1;
  }
  for (const name of branchNames) {
    const existing = branchMap.get(name);
    if (existing && !Number(existing.is_active)) {
      const error = new Error(
        `Branch "${existing.branch_name}" is inactive in the live site.`
      );
      error.status = 409;
      throw error;
    }
    if (!existing) summary.new_branches += 1;
  }

  return { summary, staffByEmployeeId, categoryMap, branchMap };
}

async function processStaffTransfer(records, dryRun) {
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;

    const { summary, staffByEmployeeId, categoryMap, branchMap } =
      await inspectStaffTransfer(connection, records);

    if (dryRun) {
      await connection.rollback();
      transactionStarted = false;
      return summary;
    }

    for (const record of records) {
      const categoryKey = record.category_name.toLowerCase();
      let category = categoryMap.get(categoryKey);
      if (!category) {
        const [insertResult] = await connection.query(
          "INSERT INTO staff_categories (category_name, is_active) VALUES (?, 1)",
          [record.category_name]
        );
        category = { id: insertResult.insertId };
        categoryMap.set(categoryKey, category);
      }

      let branchId = null;
      if (record.branch_name) {
        const branchKey = record.branch_name.toLowerCase();
        let branch = branchMap.get(branchKey);
        if (!branch) {
          const [insertResult] = await connection.query(
            "INSERT INTO staff_branches (branch_name, zkbiotime_position_id, is_active) VALUES (?, NULL, 1)",
            [record.branch_name]
          );
          branch = { id: insertResult.insertId };
          branchMap.set(branchKey, branch);
        }
        branchId = branch.id;
      }

      const existing = staffByEmployeeId.get(
        record.employee_id.toLowerCase()
      );

      if (existing) {
        const updates = [];
        const values = [];
        const staffFields = {
          belt_no: "belt_no",
          first_name: "first_name",
          last_name: "last_name",
          father_name: "father_name",
          cnic: "cnic",
          phone: "phone",
          email: "email",
          address: "address",
          designation: "designation",
          joining_date: "joining_date",
          status: "status",
          remarks: "remarks",
        };
        for (const [field, column] of Object.entries(staffFields)) {
          if (record._providedFields.has(field)) {
            updates.push(`${column} = ?`);
            values.push(record[field]);
          }
        }
        updates.push("category_id = ?");
        values.push(category.id);
        if (record._providedFields.has("branch_name")) {
          updates.push("branch_id = ?");
          values.push(branchId);
        }
        updates.push(
          "is_deleted = 0",
          "deleted_at = NULL",
          "deleted_by = NULL"
        );

        await connection.query(
          `UPDATE staff SET ${updates.join(", ")} WHERE id = ?`,
          [...values, existing.id]
        );
      } else {
        const values = [
          record.belt_no ?? null,
          record.first_name ?? null,
          record.last_name ?? null,
          record.father_name ?? null,
          record.cnic ?? null,
          record.phone ?? null,
          record.email ?? null,
          record.address ?? null,
          category.id,
          branchId,
          record.designation ?? null,
          record.joining_date ?? null,
          record.status || "ACTIVE",
          record.remarks ?? null,
        ];
        await connection.query(
          `
            INSERT INTO staff
            (
              employee_id, belt_no, first_name, last_name, father_name,
              cnic, phone, email, address, category_id, branch_id,
              designation, joining_date, status, remarks, is_deleted
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
          `,
          [record.employee_id, ...values]
        );
      }

    }

    await connection.commit();
    transactionStarted = false;
    return summary;
  } catch (error) {
    if (transactionStarted) {
      await connection.rollback();
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function transferStaff(req, res, next) {
  try {
    const mode = req.query?.mode;
    if (mode !== "preview" && mode !== "apply") {
      return res.status(400).json({
        success: false,
        message: "Transfer mode must be preview or apply.",
      });
    }

    const records = readStaffTransferFile(req);
    const dryRun = mode === "preview";
    const summary = await processStaffTransfer(records, dryRun);

    if (!dryRun) {
      await logBulkAudit(req, {
        action: "IMPORT",
        module: "STAFF",
        description: "Staff records merged from a validated PTS transfer file.",
        summary,
      });
    }

    return res.json({
      success: true,
      data: summary,
      message: dryRun
        ? "Staff transfer preview validated. No records were changed."
        : "Staff transfer completed. Existing records were merged; none were deleted.",
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }
    return next(error);
  }
}

module.exports = {
  listStaff,
  getStaff,

  listStaffCategories,
  addStaffCategory,
  editStaffCategory,

  listStaffBranches,
  addStaffBranch,
  editStaffBranch,

  addStaff,
  editStaff,
  deleteStaff,

  syncStaffMasters,
  listStaffZkAreas,
  syncAllStaffToZk,
  exportStaffTransfer,
  transferStaff,
  validateStaffTransferPayload,
};