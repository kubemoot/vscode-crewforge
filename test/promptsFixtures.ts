/** The operator's turnFile fixture (promptlayers_test.go). */
export const TURN_FILE = '---\nname: ratify\nuse: turn\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\nBody ${asker}\n';

/** The operator's TestMergeOrdersBaseMootArchetypeMootCrewArchetypeCrewAgent (promptlayers_test.go): the system text of one module per layer. */
export const SIX_LAYER_SYSTEM = 'base\n\nmoot archetype\n\nmoot\n\ncrew archetype\n\ncrew\n\nagent';

/** The operator's TestMergeARoleFileReplacesARolelessFileOfTheSameArchetypeLayer: the system text with a role file replacing a role-less one. */
export const ROLE_FILE_SYSTEM = 'plain\n\nrole\n\ncrew';
