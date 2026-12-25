// job_status：查询或取消 spawn_subagent 启动的后台作业。
// 不带 job_id 时列出最近作业；带 job_id 返回状态与结论；cancel=true 中止运行中的作业。

import { cancelJob, getJob, listJobs, loadJobs } from '../agent/jobs.js';

export const name = 'job_status';
export const description =
	'查询后台作业：不带 job_id 列出最近作业；带 job_id 返回状态、耗时与结论；cancel=true 取消运行中的作业。作业由 spawn_subagent 的 async=true 启动。';
export const group = 'agent';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：为什么查询或取消作业。必填。' },
		job_id: { type: 'string', description: '作业 ID；省略时列出最近作业。' },
		cancel: { type: 'boolean', description: 'true：取消该作业（需要 job_id）。' },
		limit: { type: 'number', description: '列表条数，默认 10，最多 30。' },
	},
	required: ['reason'],
	additionalProperties: false,
};

export async function run(app, args) {
	await loadJobs(app).catch(() => undefined);
	const id = String(args?.job_id ?? '').trim();
	if (args?.cancel === true) {
		if (!id) throw new Error('cancel=true 时需要 job_id');
		const job = getJob(id);
		if (!job) throw new Error(`作业不存在：${id}`);
		const cancelled = await cancelJob(app, id);
		return { ok: cancelled, job: getJob(id) };
	}
	if (id) {
		const job = getJob(id);
		if (!job) throw new Error(`作业不存在：${id}`);
		if (job.status === 'running') return { ...job, hint: '作业仍在运行，稍后再查。' };
		return job;
	}
	const limit = Math.max(1, Math.min(30, Number(args?.limit) || 10));
	const jobs = listJobs({ limit });
	return { count: jobs.length, jobs };
}
