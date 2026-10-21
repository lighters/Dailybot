/**
 * Chinese words that negate the action after them ("不要创建", "先不暂停"). "别" after 分/特/区/级/个 is part of a
 * word ("分别", "级别"), not a negation. Shared by the action guard and routine intent so the two never drift.
 */
export const ZH_NEGATION_WORDS = '(?:不要|(?<![分特区级个])别|不必|无需|先不|不需要|不用|禁止|暂不)';
