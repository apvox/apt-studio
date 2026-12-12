/**
 * 项目配置（project_core 一行）的字段表。
 *
 * 前端用的驼峰名与数据库里的蛇形列名必须一一对应，而这两侧都需要这组名字：
 * 渲染层要按字段读写配置，主进程要拼 SQL。放在 shared 里，两边引同一份，
 * 谁都不必去 import 对面的目录（跨层依赖类型虽然在编译期会被擦掉，
 * 但它会让"这一层到底依赖谁"变成一句需要解释的话）。
 *
 * 矩阵的第二个位置是数据库列名：它是持久化格式的一部分，改它就等于改库，
 * 所以和驼峰名写在一起、只写一份。
 */
export const TEXT_FIELDS = [
  ['projectName', 'project_name'],
  ['genre', 'genre'],
  ['subGenre', 'sub_genre'],
  ['targetAudience', 'target_audience'],
  ['plotStructure', 'plot_structure'],
  ['narrativePOV', 'narrative_pov'],
  ['writingStyle', 'writing_style'],
  ['referenceWorks', 'reference_works'],
  ['globalGuidance', 'global_guidance'],
  ['contentBoundaries', 'content_boundaries'],
  ['goldenFinger', 'golden_finger'],
  ['premise', 'premise'],
  ['worldbuilding', 'worldbuilding'],
  ['charactersArch', 'characters_arch'],
  ['synopsis', 'synopsis'],
  ['characterStates', 'character_states'],
  ['protagonistProfile', 'protagonist_profile'],
  ['coreOutline', 'core_outline'],
  ['worldSetting', 'world_setting'],
  ['bannedElements', 'banned_elements'],
  ['foreshadowDensity', 'foreshadow_density'],
  ['priorityAspects', 'priority_aspects'],
  ['collaborationRole', 'collaboration_role'],
  ['collaborationMethod', 'collaboration_method'],
  ['generationStrategy', 'generation_strategy'],
  ['consistencyLevel', 'consistency_level'],
  ['characterManagement', 'character_management'],
  ['foreshadowStrategy', 'foreshadow_strategy'],
  ['storyThemeType', 'story_theme_type'],
  ['readerDesireEntry', 'reader_desire_entry'],
  ['structureModel', 'structure_model'],
  ['narrativeLineMode', 'narrative_line_mode'],
  ['perfectEnding', 'perfect_ending'],
  ['preferredHookTypes', 'preferred_hook_types'],
  ['writeMode', 'write_mode'],
] as const

export const NUMBER_FIELDS = [
  ['totalChapters', 'total_chapters'],
  ['wordsPerChapter', 'words_per_chapter'],
] as const

/** 设定字段的驼峰名 / 数字列的驼峰名，外部按需直接引用 */
export type TextField = (typeof TEXT_FIELDS)[number][0]
export type NumberField = (typeof NUMBER_FIELDS)[number][0]
export type TextColumn = (typeof TEXT_FIELDS)[number][1]
export type NumberColumn = (typeof NUMBER_FIELDS)[number][1]

/** 一条完整项目配置：文本字段一律给串（未设置为空串），数字字段给数 */
export type ProjectCoreData = Record<TextField, string> & Record<NumberField, number>
