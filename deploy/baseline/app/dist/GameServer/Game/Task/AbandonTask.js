'use strict';
// 放弃普通任务（DELETE_TASK 2205）：客户端 TasksManager.quit 只对"已接受"的普通任务发送，收到回包后在本地改为未接受。
// 删除任务记录与任务缓存，与任务 7 的放弃方式相同；日常任务走 2232，任务 7 由 Task7 处理。
const { DatabaseManager } = require('../../../DataBase/DatabaseManager');
const { TaskStatus } = require('../../../DataBase/models/TaskData');
const { TaskConfig } = require('../../../shared/config/game/TaskConfig');

class AbandonTaskError extends Error {}

async function AbandonTask(player, taskId) {
    const config = TaskConfig.Instance.GetTask(taskId);
    if (taskId === 7 || config?.type === 'daily') throw new AbandonTaskError('Task is not abandoned through DELETE_TASK');
    const tasks = player.TaskManager.TaskData;
    if (taskId === 131) await require('../Battle/TrainingBattleRuntime').CancelFor(player, 2);
    await DatabaseManager.Instance.WithConnection(async driver => {
        let committed = false;
        await driver.beginTransaction();
        try {
            const lock = DatabaseManager.Instance.DatabaseType === 'mysql' ? ' FOR UPDATE' : '';
            const rows = await driver.query('SELECT task_list, task_buffers FROM player_tasks WHERE owner_id = ?' + lock, [player.Uid]);
            if (!rows[0]) throw new Error('Task data missing');
            const list = JSON.parse(rows[0].task_list), buffers = JSON.parse(rows[0].task_buffers);
            const task = list[taskId];
            if (!task || (task.status !== TaskStatus.ACCEPTED && task.status !== TaskStatus.IN_PROGRESS))
                throw new AbandonTaskError('Task is not active');
            delete list[taskId];
            delete buffers[taskId];
            const result = await driver.execute('UPDATE player_tasks SET task_list = ?, task_buffers = ? WHERE owner_id = ?',
                [JSON.stringify(list), JSON.stringify(buffers), player.Uid]);
            if (result.affectedRows !== 1) throw new Error('Task data disappeared');
            await driver.commit();
            committed = true;
            tasks.TaskList.delete(taskId);
            tasks.TaskBuffers.delete(taskId);
        } catch (error) {
            if (!committed) await driver.rollback();
            throw error;
        }
    });
}
module.exports = { AbandonTask, AbandonTaskError };
