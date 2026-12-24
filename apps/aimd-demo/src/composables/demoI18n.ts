import { computed, ref, watch } from 'vue'

export type DemoLocale = 'en-US' | 'zh-CN'

const DEMO_LOCALE_STORAGE_KEY = 'aimd-demo-locale'

function isDemoLocale(value: unknown): value is DemoLocale {
  return value === 'en-US' || value === 'zh-CN'
}

function detectRuntimeLocale(): DemoLocale {
  if (typeof window !== 'undefined') {
    const storedLocale = window.localStorage.getItem(DEMO_LOCALE_STORAGE_KEY)
    if (isDemoLocale(storedLocale)) {
      return storedLocale
    }
  }

  if (typeof document !== 'undefined') {
    const htmlLang = document.documentElement?.lang?.trim()
    if (htmlLang?.toLowerCase().startsWith('zh')) {
      return 'zh-CN'
    }
    if (htmlLang?.toLowerCase().startsWith('en')) {
      return 'en-US'
    }
  }

  if (typeof navigator !== 'undefined') {
    const runtimeLocale = navigator.language || navigator.languages?.[0]
    if (runtimeLocale?.toLowerCase().startsWith('zh')) {
      return 'zh-CN'
    }
  }

  return 'zh-CN'
}

export interface DemoMessages {
  app: {
    title: string
    languageLabel: string
    localeNames: Record<DemoLocale, string>
    links: {
      docs: string
      github: string
    }
  }
  nav: {
    tutorial: string
    examples: string
    core: string
    editor: string
    renderer: string
    recorder: string
  }
  common: {
    aimdSource: string
    extractedFields: string
    htmlSource: string
    astOutput: string
    reset: string
    resetForm: string
    loadingEditor: string
    renderPreview: string
    collectedData: string
  }
  examples: {
    title: string
    resetCurrent: string
    changeCurrent: string
    hideList: string
    exampleBadge: string
    caseBadge: string
    protocolBadge: string
  }
  pages: {
    core: {
      desc: string
    }
    editor: {
      title: string
      templatePickerTitle: string
      changeTemplate: string
      loadTemplate: string
      blankTemplateHint: string
      templateLoaded: string
      draftRestored: string
      draftSaveFailed: string
      draftSaving: string
      draftSaved: string
      retryDraftRestore: string
      draftLoading: string
      saveTemplate: string
      saveRecord: string
      templateSaved: string
      recordSaved: (version: number) => string
      recordSaveFailed: string
      externalRecordFiles: (count: number) => string
      sourceTitle: string
      editForm: string
      splitView: string
      fieldDetails: string
      previewTitle: string
      recorderTitle: string
      recordTableTitle: string
      recordCompareTitle: string
      previewModeLabel: string
      renderMode: string
      recorderMode: string
      singleRecordMode: string
      recordTableMode: string
      recordCompareHint: string
      recordCompareMode: (count: number) => string
      emptyPreview: string
      emptyRecorder: string
      renderFailed: string
      recorderFailed: string
      insertFigureTitle: string
      localFigureMode: string
      remoteFigureMode: string
      chooseLocalFigure: string
      changeLocalFigure: string
      localFigureHint: string
      insertLocalFigure: string
      insertRemoteFigure: string
      remoteFigureUrl: string
      figureTitle: string
      figureLegend: string
      closePanel: string
      invalidRemoteFigureUrl: string
      selectLocalFigureFirst: string
      figureInserted: string
      clearContent: string
      contentCleared: string
      importPackage: string
      importPackageHint: string
      importingPackage: string
      packageImported: string
      packageImportedRecords: string
      packageImportedRecordCount: (count: number) => string
      packageImportFailed: string
      packageImportNoAimd: string
      packageImportUnsupportedAira: string
      packageImportNoRecords: string
      packageImportMissingProtocol: string
      importedRecordSelect: string
      importedRecordNoMatches: string
      importedRecordFilterField: string
      importedRecordFilterOperator: string
      importedRecordFilterAllFields: string
      importedRecordFilterContains: string
      importedRecordFilterEquals: string
      importedRecordFilterRegex: string
      importedRecordFilterPlaceholder: string
      importedRecordFilterCount: (shown: number, total: number) => string
      showImportedRecordFilter: string
      hideImportedRecordFilter: string
      downloadAimd: string
      downloadAira: string
      packagingDownload: string
      fileCount: string
      fileTotalSize: string
      showFiles: string
      hideFiles: string
      removeFile: string
      ready: string
      uploadSkipped: string
      downloadCompleteAimd: string
      downloadCompleteAira: string
      figureIdsGenerated: (count: number) => string
      downloadFailed: string
    }
    renderer: {
      desc: string
      tabs: {
        html: string
        vue: string
        fields: string
      }
    }
    recorder: {
      desc: string
      inlineFormTitle: string
    }
    examples: {
      title: string
      desc: string
      workbenchTitle: string
      panelLabel: string
      stats: {
        var: string
        table: string
        step: string
        check: string
        refs: string
      }
      tabs: {
        workbench: string
        preview: string
        fields: string
      }
      quiz: {
        score: string
        review: string
        explanations: string
        submitted: string
        explanationModes: {
          hidden: string
          selected: string
          submitted: string
          graded: string
        }
      }
    }
    tutorial: {
      title: string
      desc: string
      progressLabel: string
      lessonLabel: string
      focusLabel: string
      syntaxLabel: string
      checklistLabel: string
      hintsLabel: string
      hintLabel: string
      solutionLabel: string
      feedbackLabel: string
      parseErrorLabel: string
      renderErrorLabel: string
      tabs: {
        guide: string
        preview: string
        fields: string
      }
      actions: {
        restoreStarter: string
        loadSolution: string
        showSolution: string
        hideSolution: string
        previous: string
        next: string
      }
      status: {
        completedTitle: string
        completedBody: string
        inProgressTitle: string
        inProgressBody: string
        finishedTitle: string
        finishedBody: string
      }
    }
  }
}

const BASE_DEMO_MESSAGES: Record<DemoLocale, DemoMessages> = {
  'en-US': {
    app: {
      title: 'Airalogy Markdown Demo',
      languageLabel: 'Language',
      localeNames: {
        'en-US': 'English',
        'zh-CN': '中文',
      },
      links: {
        docs: 'Docs',
        github: 'GitHub',
      },
    },
    nav: {
      tutorial: 'Interactive Tutorial',
      examples: 'Examples',
      core: 'Core Parser',
      editor: 'Online Editor',
      renderer: 'Renderer',
      recorder: 'Recorder',
    },
    common: {
      aimdSource: 'AIMD Source',
      extractedFields: 'Extracted Fields (ExtractedAimdFields)',
      htmlSource: 'HTML Source',
      astOutput: 'AST Output (MDAST)',
      reset: 'Reset',
      resetForm: 'Reset Form',
      loadingEditor: 'Loading editor...',
      renderPreview: 'Render Preview',
      collectedData: 'Collected Data (Record Data)',
    },
    examples: {
      title: 'Cases and Examples',
      resetCurrent: 'Reset Current',
      changeCurrent: 'Change Example',
      hideList: 'Hide Examples',
      exampleBadge: 'Example',
      caseBadge: 'Case',
      protocolBadge: 'Protocol',
    },
    pages: {
      core: {
        desc: 'AIMD core parser that converts AIMD source into AST and extracted field metadata',
      },
      editor: {
        title: 'AIMD Online Editor',
        templatePickerTitle: 'Example Template',
        changeTemplate: 'Choose Template',
        loadTemplate: 'Load Template',
        blankTemplateHint: 'Start from a blank AIMD document, or load an example template as a base for editing.',
        templateLoaded: 'Template loaded',
        draftRestored: 'Local draft restored',
        draftSaveFailed: 'Local draft could not be saved',
        draftSaving: 'Saving draft...',
        draftSaved: 'Draft saved locally',
        retryDraftRestore: 'Retry draft recovery',
        draftLoading: 'Restoring draft...',
        saveTemplate: 'Save template',
        saveRecord: 'Save record .aira',
        templateSaved: 'Template downloaded (without record values)',
        recordSaved: version => `Record v${version} downloaded as .aira`,
        recordSaveFailed: 'Record could not be saved',
        externalRecordFiles: count => `${count} external attachment reference(s) were preserved without file contents.`,
        sourceTitle: 'Editor',
        editForm: 'Edit',
        splitView: 'Side by side',
        fieldDetails: 'Show field details',
        previewTitle: 'Preview',
        recorderTitle: 'Fill record',
        recordTableTitle: 'Records Table',
        recordCompareTitle: 'Record Comparison',
        previewModeLabel: 'Preview mode',
        renderMode: 'Read template',
        recordCompareHint: 'Select 2–4 records to compare them.',
        recorderMode: 'Fill record',
        singleRecordMode: 'Record',
        recordTableMode: 'Table',
        recordCompareMode: count => `Compare (${count})`,
        emptyPreview: 'Preview will appear here after you add AIMD content.',
        emptyRecorder: 'Fillable fields will appear here after you add AIMD variables, steps, checks, tables, or quizzes.',
        renderFailed: 'Preview failed',
        recorderFailed: 'Recorder failed',
        insertFigureTitle: 'Insert figure',
        localFigureMode: 'Local image',
        remoteFigureMode: 'Image URL',
        chooseLocalFigure: 'Choose local image',
        changeLocalFigure: 'Change local image',
        localFigureHint: 'Package an image file into the downloaded .aira archive.',
        insertLocalFigure: 'Insert local figure',
        insertRemoteFigure: 'Insert URL figure',
        remoteFigureUrl: 'Image URL',
        figureTitle: 'Title (optional)',
        figureLegend: 'Legend (optional)',
        closePanel: 'Close',
        invalidRemoteFigureUrl: 'Enter an http:// or https:// image URL.',
        selectLocalFigureFirst: 'Choose a local image first.',
        figureInserted: 'Figure inserted',
        clearContent: 'Clear',
        contentCleared: 'Content cleared',
        importPackage: 'Import package',
        importPackageHint: 'Import a .zip folder bundle, a single-protocol .aira, or a records .aira that embeds its protocol. Records archives open in a searchable table; select two to four rows to compare them.\n\nRecommended ZIP structure:\nmy-protocol/\n├─ protocol.aimd\n└─ files/\n   ├─ workflow.png\n   └─ chart.svg\n\nThe outer folder is optional. The editor looks for protocol.aimd first, then index.aimd, then the first .aimd file. Figure src paths must match the files inside the package, for example src: files/workflow.png.',
        importingPackage: 'Importing...',
        packageImported: 'Package imported',
        packageImportedRecords: 'Record imported',
        packageImportedRecordCount: count => `${count} records imported`,
        packageImportFailed: 'Package import failed',
        packageImportNoAimd: 'No .aimd file was found in the package.',
        packageImportUnsupportedAira: 'Only protocol .aira and records .aira archives can be imported into this editor.',
        packageImportNoRecords: 'The records archive does not contain any record entries.',
        packageImportMissingProtocol: 'The record does not reference a protocol included in the archive',
        importedRecordSelect: 'Imported record',
        importedRecordNoMatches: 'No matching records',
        importedRecordFilterField: 'Record filter field',
        importedRecordFilterOperator: 'Record filter operator',
        importedRecordFilterAllFields: 'All fields',
        importedRecordFilterContains: 'contains',
        importedRecordFilterEquals: 'equals',
        importedRecordFilterRegex: 'regex',
        importedRecordFilterPlaceholder: 'Filter records',
        importedRecordFilterCount: (shown, total) => `${shown} / ${total}`,
        showImportedRecordFilter: 'Filter records',
        hideImportedRecordFilter: 'Hide filter',
        downloadAimd: 'Download .aimd',
        downloadAira: 'Download .aira',
        packagingDownload: 'Packaging...',
        fileCount: 'Protocol files',
        fileTotalSize: 'Total',
        showFiles: 'Show files',
        hideFiles: 'Hide files',
        removeFile: 'Remove',
        ready: 'Ready',
        uploadSkipped: 'No image file was selected.',
        downloadCompleteAimd: 'Downloaded .aimd',
        downloadCompleteAira: 'Downloaded .aira',
        figureIdsGenerated: count => `Generated and wrote IDs for ${count} ${count === 1 ? 'figure' : 'figures'}.`,
        downloadFailed: 'Download failed',
      },
      renderer: {
        desc: 'Preview the document and diagrams or inspect static HTML and extracted fields.',
        tabs: {
          html: 'Static HTML',
          vue: 'Interactive preview',
          fields: 'Extracted Fields',
        },
      },
      recorder: {
        desc: 'AIMD protocol recorder with inline data entry, source-linked recorder editing, and recorder-side visual field editing',
        inlineFormTitle: 'Inline Record Form',
      },
      examples: {
        title: 'AIMD Examples',
        desc: 'Load repository AIMD cases, official protocol AIMD sources, and demo examples into one workbench for source editing, rendered preview, recorder entry, extracted fields, and collected record data.',
        workbenchTitle: 'Case Workbench',
        panelLabel: 'Example view',
        stats: {
          var: 'Vars',
          table: 'Tables',
          step: 'Steps',
          check: 'Checks',
          refs: 'Refs',
        },
        tabs: {
          workbench: 'Workbench',
          preview: 'Render Preview',
          fields: 'Extracted Fields',
        },
        quiz: {
          score: 'Score',
          review: 'Review',
          explanations: 'Explanations',
          submitted: 'Submitted',
          explanationModes: {
            hidden: 'Hidden',
            selected: 'Selected',
            submitted: 'Submitted',
            graded: 'Graded',
          },
        },
      },
      tutorial: {
        title: 'Interactive AIMD Tutorial',
        desc: 'Learn AIMD syntax by editing short exercises with live checks, rendered preview, and extracted fields.',
        progressLabel: 'Progress',
        lessonLabel: 'Lesson',
        focusLabel: 'Focus',
        syntaxLabel: 'Syntax Pattern',
        checklistLabel: 'Pass Checks',
        hintsLabel: 'Hints',
        hintLabel: 'Hint',
        solutionLabel: 'Solution',
        feedbackLabel: 'Feedback',
        parseErrorLabel: 'Parser Feedback',
        renderErrorLabel: 'Renderer Feedback',
        tabs: {
          guide: 'Guide',
          preview: 'Preview',
          fields: 'Fields',
        },
        actions: {
          restoreStarter: 'Restore Starter',
          loadSolution: 'Load Solution',
          showSolution: 'Show Solution',
          hideSolution: 'Hide Solution',
          previous: 'Previous',
          next: 'Next Lesson',
        },
        status: {
          completedTitle: 'Lesson complete',
          completedBody: 'All checks are passing. Move on when you are ready.',
          inProgressTitle: 'Keep editing',
          inProgressBody: 'Work through the checks on the right. The preview and extracted fields update as you type.',
          finishedTitle: 'Tutorial complete',
          finishedBody: 'You finished every lesson. Revisit any step, tweak the snippets, or continue into the package demos.',
        },
      },
    },
  },
  'zh-CN': {
    app: {
      title: 'Airalogy Markdown Demo',
      languageLabel: '语言',
      localeNames: {
        'en-US': 'English',
        'zh-CN': '中文',
      },
      links: {
        docs: '文档站',
        github: 'GitHub',
      },
    },
    nav: {
      tutorial: '交互式教程',
      examples: '案例',
      core: 'Core 解析器',
      editor: '在线编辑',
      renderer: 'Renderer 渲染器',
      recorder: 'Recorder 记录器',
    },
    common: {
      aimdSource: 'AIMD 源码',
      extractedFields: '提取的字段 (ExtractedAimdFields)',
      htmlSource: 'HTML 源码',
      astOutput: 'AST 输出 (MDAST)',
      reset: '重置',
      resetForm: '重置表单',
      loadingEditor: '加载编辑器...',
      renderPreview: '渲染预览',
      collectedData: '收集到的数据 (Record Data)',
    },
    examples: {
      title: '案例和示例',
      resetCurrent: '重置当前示例',
      changeCurrent: '切换示例',
      hideList: '收起示例',
      exampleBadge: '示例',
      caseBadge: '案例',
      protocolBadge: '协议',
    },
    pages: {
      core: {
        desc: 'AIMD 核心解析器 — 将 AIMD 源码解析为 AST 并提取字段信息',
      },
      editor: {
        title: 'AIMD 在线编辑器',
        templatePickerTitle: '案例模板',
        changeTemplate: '选择模板',
        loadTemplate: '加载模板',
        blankTemplateHint: '默认从空白 AIMD 开始，也可以加载一个案例模板作为基础再修改。',
        templateLoaded: '已加载模板',
        draftRestored: '已恢复本地草稿',
        draftSaveFailed: '本地草稿保存失败',
        draftSaving: '正在保存草稿…',
        draftSaved: '草稿已保存到本机',
        retryDraftRestore: '重试恢复草稿',
        draftLoading: '正在恢复草稿…',
        saveTemplate: '保存模板',
        saveRecord: '保存记录 .aira',
        templateSaved: '模板已下载（不含填写值）',
        recordSaved: version => `记录 v${version} 已下载为 .aira`,
        recordSaveFailed: '记录保存失败',
        externalRecordFiles: count => `${count} 个外部附件仅保留引用，包内不含文件内容。`,
        sourceTitle: '编辑器',
        editForm: '编辑',
        splitView: '并排显示',
        fieldDetails: '显示字段信息',
        previewTitle: '预览',
        recorderTitle: '填写记录',
        recordTableTitle: '记录表格',
        recordCompareTitle: '记录对比',
        previewModeLabel: '预览模式',
        renderMode: '阅读模板',
        recordCompareHint: '勾选 2 至 4 条记录后可进行对比。',
        recorderMode: '填写记录',
        singleRecordMode: '单条',
        recordTableMode: '表格',
        recordCompareMode: count => `对比 (${count})`,
        emptyPreview: '添加 AIMD 内容后，这里会显示实时预览。',
        emptyRecorder: '添加 AIMD 变量、步骤、检查点、表格或题目后，这里会显示可填写表单。',
        renderFailed: '预览失败',
        recorderFailed: '表单渲染失败',
        insertFigureTitle: '插入图片',
        localFigureMode: '本地图片',
        remoteFigureMode: '网络图片',
        chooseLocalFigure: '选择本地图片',
        changeLocalFigure: '更换本地图片',
        localFigureHint: '把图片文件打包进下载的 .aira 归档。',
        insertLocalFigure: '插入本地图片',
        insertRemoteFigure: '插入网络图片',
        remoteFigureUrl: '图片 URL',
        figureTitle: '标题（可选）',
        figureLegend: '图注（可选）',
        closePanel: '关闭',
        invalidRemoteFigureUrl: '请输入 http:// 或 https:// 图片 URL。',
        selectLocalFigureFirst: '请先选择一张本地图片。',
        figureInserted: '已插入图片',
        clearContent: '清空',
        contentCleared: '已清空',
        importPackage: '导入包',
        importPackageHint: '导入 .zip 文件夹包、单 Protocol 的 .aira，或内嵌 Protocol 的 Records .aira。Records 归档会直接进入可筛选的表格；选中 2–4 条后可以对比。\n\n推荐 ZIP 结构：\nmy-protocol/\n├─ protocol.aimd\n└─ files/\n   ├─ workflow.png\n   └─ chart.svg\n\n外层文件夹可以省略。编辑器会优先读取 protocol.aimd，其次读取 index.aimd，再其次读取第一个 .aimd 文件。图片的 fig.src 要和包内文件路径一致，例如 src: files/workflow.png。',
        importingPackage: '正在导入...',
        packageImported: '已导入包',
        packageImportedRecords: '已导入 Record',
        packageImportedRecordCount: count => `已导入 ${count} 个 Records`,
        packageImportFailed: '导入包失败',
        packageImportNoAimd: '压缩包中没有找到 .aimd 文件。',
        packageImportUnsupportedAira: '当前编辑器支持导入 Protocol .aira 或 Records .aira 归档。',
        packageImportNoRecords: 'Records 归档中没有 Record 条目。',
        packageImportMissingProtocol: '这个 Record 没有引用归档中内嵌的 Protocol',
        importedRecordSelect: '已导入 Record',
        importedRecordNoMatches: '没有匹配的 Records',
        importedRecordFilterField: 'Record 过滤字段',
        importedRecordFilterOperator: 'Record 过滤方式',
        importedRecordFilterAllFields: '全部字段',
        importedRecordFilterContains: '包含',
        importedRecordFilterEquals: '等于',
        importedRecordFilterRegex: '正则',
        importedRecordFilterPlaceholder: '过滤 Records',
        importedRecordFilterCount: (shown, total) => `${shown} / ${total}`,
        showImportedRecordFilter: '筛选记录',
        hideImportedRecordFilter: '收起筛选',
        downloadAimd: '下载 .aimd',
        downloadAira: '下载 .aira',
        packagingDownload: '正在打包...',
        fileCount: 'Protocol 文件',
        fileTotalSize: '总大小',
        showFiles: '查看文件',
        hideFiles: '收起文件',
        removeFile: '移除',
        ready: '就绪',
        uploadSkipped: '未选择图片文件。',
        downloadCompleteAimd: '已下载 .aimd',
        downloadCompleteAira: '已下载 .aira',
        figureIdsGenerated: count => `已为 ${count} 张图片生成并写入 ID。`,
        downloadFailed: '下载失败',
      },
      renderer: {
        desc: '查看文档与图表，或检查静态 HTML 和提取的字段。',
        tabs: {
          html: '静态 HTML',
          vue: '交互预览',
          fields: '提取字段',
        },
      },
      recorder: {
        desc: 'AIMD 数据记录器 — 支持协议内联录入、源码联动编辑器，以及 recorder 内可视化 field 编辑',
        inlineFormTitle: '数据记录表单（内联）',
      },
      examples: {
        title: 'AIMD 案例',
        desc: '把仓库中的 AIMD 案例、官方协议 AIMD 源码和 demo 示例载入一个工作台，统一完成源码编辑、渲染预览、数据填写、字段查看和 Record 数据收集。',
        workbenchTitle: '案例工作台',
        panelLabel: '案例视图',
        stats: {
          var: '变量',
          table: '变量表',
          step: '步骤',
          check: '检查',
          refs: '引用',
        },
        tabs: {
          workbench: '工作台',
          preview: '渲染预览',
          fields: '提取字段',
        },
        quiz: {
          score: '得分',
          review: '需复核',
          explanations: '解析',
          submitted: '已提交',
          explanationModes: {
            hidden: '隐藏',
            selected: '选中项',
            submitted: '提交后',
            graded: '评分后',
          },
        },
      },
      tutorial: {
        title: 'AIMD 交互式教程',
        desc: '通过短练习、实时校验、渲染预览和字段提取，快速学会 AIMD 语法。',
        progressLabel: '进度',
        lessonLabel: '课程',
        focusLabel: '重点',
        syntaxLabel: '语法模式',
        checklistLabel: '通过条件',
        hintsLabel: '提示',
        hintLabel: '提示',
        solutionLabel: '参考答案',
        feedbackLabel: '反馈',
        parseErrorLabel: '解析反馈',
        renderErrorLabel: '渲染反馈',
        tabs: {
          guide: '指南',
          preview: '预览',
          fields: '字段',
        },
        actions: {
          restoreStarter: '恢复起始内容',
          loadSolution: '载入答案',
          showSolution: '显示答案',
          hideSolution: '隐藏答案',
          previous: '上一课',
          next: '下一课',
        },
        status: {
          completedTitle: '本课完成',
          completedBody: '所有检查都通过了，可以继续下一课。',
          inProgressTitle: '继续编辑',
          inProgressBody: '根据右侧检查项逐步完成，预览和字段结果会实时更新。',
          finishedTitle: '教程完成',
          finishedBody: '你已经完成全部课程。可以回看任意一课继续修改，也可以继续浏览其他 demo。',
        },
      },
    },
  },
}

const locale = ref<DemoLocale>(detectRuntimeLocale())

watch(locale, (value) => {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = value
  }
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(DEMO_LOCALE_STORAGE_KEY, value)
  }
}, { immediate: true })

export function useDemoLocale() {
  return {
    locale,
  }
}

export function useDemoMessages() {
  return computed(() => BASE_DEMO_MESSAGES[locale.value])
}
