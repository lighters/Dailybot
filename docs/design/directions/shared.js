// Synthetic content shared by the direction mockups. Nothing here is real data.
const params = new URLSearchParams(location.search);
const STATE = params.get('state') || 'start';
const BOTS = Number(params.get('bots') || '4');
const NAMES = ['会议助手', '项目晨报助手', '研究助手', '周报助手', '客户跟进助手', '合同审阅助手', '招聘协调助手', '数据看板助手', '发布说明助手',
  '竞品观察助手', '预算跟踪助手', '采购比价助手', '活动筹备助手', '知识库维护助手', '工单分流助手', '季度复盘助手', '培训安排助手', '舆情摘要助手',
  '供应商沟通助手', '差旅安排助手', '法务问答助手', '设计评审助手', '测试报告助手', '值班排班助手', '市场周报助手', '合作伙伴助手', '年度总结助手',
  '简历初筛助手', '需求澄清助手'];
const COLORS = ['#6a9c87', '#8874bf', '#688caa', '#b07860', '#9a6a4a', '#4f6e5c'];
function bots() {
  const list = [{ name: 'Daily', purpose: '主助手 · 接收目标，协调专业助手', main: true, color: '#b07860', state: 'idle' }];
  for (let i = 0; i < BOTS - 1; i++) {
    list.push({ name: NAMES[i % NAMES.length] + (i >= NAMES.length ? ` ${i + 1}` : ''), purpose: ['整理纪要与行动项', '每天 9:00 生成晨报', '核对来源与待核项', '汇总本周进展'][i % 4],
      color: COLORS[i % COLORS.length], state: i === 1 ? 'running' : i === 2 ? 'failed' : 'idle' });
  }
  return list;
}
const REQUEST = '根据今天的项目更新生成晨报：列出变化、风险和待办，标出负责人和期限，缺的信息标待核。';
const RESULT = {
  title: '项目晨报 · 10 月 19 日', source: '来源：项目更新.md v3 · 10 月 19 日 08:52', version: '第 2 版（已修订期限）',
  changes: ['帮助页周一上线，截图尚未完成（林宁）', '导出按钮报错已定位，修复排期 10 月 23 日（周岚）'],
  risks: ['年份未在来源中注明，期限按本年理解（待核）'],
  todos: [['截图补齐', '林宁', '待核'], ['导出按钮修复', '周岚', '10 月 23 日'], ['上线通知', '待定', '周一前']],
};
const STEPS = [['读取 2 篇资料', 'done', '1 秒'], ['提取变化与风险', 'done', '6 秒'], ['生成晨报', 'running', '']];
const FAILURE = { reason: '已连接的模型都没能完成这次回复，请检查模型连接。', saved: '计划操作已保存：每天 09:00 生成晨报' };
window.MOCK = { STATE, BOTS, bots, REQUEST, RESULT, STEPS, FAILURE };
