module.exports = {
  root: true,
  env: { browser: true, es2020: true },
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended', 'plugin:react-hooks/recommended', 'plugin:storybook/recommended'],
  ignorePatterns: ['dist', 'dist-electron', 'build', 'docs', '.eslintrc.cjs', 'resources-extra', 'Temp', 'release'],
  parser: '@typescript-eslint/parser',
  plugins: ['react-refresh'],
  overrides: [
    {
      /* scripts/ 下的 ESM/JS 跑在 Node 里：顶层 env 是 browser，
         `process` 在那里被判成"未定义"，报出来的是假红（门要能当门用，
         先得让它的判据是对的）。.cjs 一类的 CommonJS 脚本不在默认 lint 范围里，
         不在这里顺手打开 —— 打开就是 90 条 "require is forbidden" 的噪音。 */
      files: ['scripts/**/*.js'],
      env: { node: true, browser: false },
    },
  ],
  rules: {
    'react-refresh/only-export-components': [
      'warn',
      { allowConstantExport: true },
    ],
    // V61 稳定版：_ 前缀参数/变量视为有意忽略（回调占位参数）
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    // V61 稳定版：外部 API 数据 any 降为 warn（结构动态——类型化成本高收益低）
    '@typescript-eslint/no-explicit-any': 'warn',
    // V61 稳定版：react-hooks 编译器规则（v6 新规则——性能建议非功能性 bug——降 warn）
    'react-hooks/set-state-in-effect': 'warn',
    'react-hooks/preserve-manual-memoization': 'warn',
    'react-hooks/immutability': 'warn',
    'react-hooks/refs': 'warn',
  },
}
