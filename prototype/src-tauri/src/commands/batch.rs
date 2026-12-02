//! 批量 command 的公共边界说明。
//!
//! 具体批量 mutation 位于 `commands::library`，本模块集中保留取消入口的
//! 模块边界，避免未来把批量状态、逐项结果和普通单条 mutation 混在一起。

use serde::Serialize;
use tauri::State;

use super::{command_error, is_valid_operation_id, BatchState, CommandError};

#[derive(Debug, Serialize)]
pub struct BatchCancelResult {
    pub requested: bool,
}

#[tauri::command]
pub fn cancel_batch_operation(
    operation_id: String,
    state: State<'_, BatchState>,
) -> Result<BatchCancelResult, CommandError> {
    if !is_valid_operation_id(&operation_id) {
        return Err(command_error(
            "invalid-operation-id",
            "批量操作标识无效",
            false,
            "unchanged",
        ));
    }
    let requested = state.cancel(&operation_id)?;
    Ok(BatchCancelResult { requested })
}
