import { expect, test } from 'vitest';
import { recoveryDrill } from '../scripts/recovery-drill.js';
test('four actual SIGKILL boundaries recover original tasks without duplicate responses', async () => {
  const evidence = await recoveryDrill();
  expect(evidence).toHaveLength(4); expect(evidence.every(e => e.status === 'passed')).toBe(true);
}, 45000);
test('bot creation committed before tool receipt survives SIGKILL without duplicate bot', async () => {
  const evidence = await recoveryDrill(['afterBotCreated']);
  expect(evidence[0].status).toBe('passed');
}, 20000);
test('Routine commit before Pi tool receipt survives actual SIGKILL without duplicate schedule',async()=>{
 const evidence=await recoveryDrill(['afterRoutineChanged']);expect(evidence[0].status).toBe('passed');
},20000);
test('professional Bot admission before tool receipt survives SIGKILL with stable parent/child and one result each',async()=>{
 const evidence=await recoveryDrill(['afterHandoffAdmitted']);expect(evidence[0].status).toBe('passed');
},20000);
