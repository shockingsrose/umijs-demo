import { IApi } from 'umi';
import path from 'path';
import fs from 'fs';
import * as ts from 'typescript';

interface Options {
  include: (string | RegExp)[];
  output: string;
  project: string;
  cwd: string;
}

interface DependencyInfo {
  dependencies: {
    [key: string]: string[];
  };
}

interface AnalyzeTable {
  /** 本次分析唯一 ID */
  id: string;
  project: string;
  commitHash: string;
  branch: string;
  source: 'INSTALL' | 'STATIC_ANALYSIS' | 'RUNTIME';
}

interface AnalyzeRecordTable {
  analyzeId: string;
  package: string;
  packageVersion: string;
  file?: string;
  routePath?: string;
}

function getAllFiles(dir: string, extensions: string[]): string[] {
  const files: string[] = [];
  const items = fs.readdirSync(dir);

  items.forEach(item => {
    const fullPath = path.join(dir, item);
    const stat = fs.statSync(fullPath);

    if (stat.isDirectory()) {
      if (item !== 'node_modules' && !item.startsWith('.')) {
        files.push(...getAllFiles(fullPath, extensions));
      }
    } else if (extensions.includes(path.extname(item))) {
      files.push(fullPath);
    }
  });

  return files;
}

function analyzeImports(filePath: string, packagePattern: string | RegExp): string[] {
  const sourceFile = ts.createSourceFile(
    filePath,
    fs.readFileSync(filePath, 'utf-8'),
    ts.ScriptTarget.ESNext,
    true
  );

  const imports: string[] = [];

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const moduleSpecifier = node.moduleSpecifier.getText().replace(/['"]/g, '');
      const pattern = typeof packagePattern === 'string' ? new RegExp('^' + packagePattern) : packagePattern;
      
      if (pattern.test(moduleSpecifier)) {
        if (node.importClause?.namedBindings) {
          if (ts.isNamedImports(node.importClause.namedBindings)) {
            // 处理 import { X } from 'package' 的情况
            imports.push(
              ...node.importClause.namedBindings.elements.map(
                el => el.name.text
              )
            );
          } else if (ts.isNamespaceImport(node.importClause.namedBindings)) {
            // 处理 import * as X from 'package' 的情况
            imports.push(node.importClause.namedBindings.name.text);
          }
        } else if (node.importClause?.name) {
          // 处理 import X from 'package' 的情况
          imports.push(node.importClause.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return imports;
}

function reportDependency(dependencies: { [key: string]: DependencyInfo }) {
  // TODO: 实现依赖上报逻辑
  Object.entries(dependencies).forEach(([packageName, info]) => {
    // 在这里添加数据上报逻辑
  });
}

export default (api: IApi) => {
  api.describe({
    key: 'componentManifest',
    config: {
      schema({ zod }) {
        return zod.object({
          include: zod.array(zod.union([zod.string(), zod.instanceof(RegExp)])).default([]),
          output: zod.string().default('component-manifest.json'),
          enabled: zod.boolean().default(true),
        });
      },
    },
    enableBy: api.EnableBy.config
  });

  // 在构建完成后分析依赖
  api.onBuildComplete(({ err }) => {
    if (err || !api.userConfig.componentManifest?.enabled) return;

    const { include = [], output = 'component-manifest.json' } = api.userConfig.componentManifest;
    const cwd = api.cwd;
    const project = api.pkg.name || '';

    try {
      const dependencies: { [key: string]: DependencyInfo } = {};

      // 初始化每个包的依赖对象
      for (const pattern of include) {
        const packageName = typeof pattern === 'string' ? pattern : pattern.source;
        dependencies[packageName] = {
          dependencies: {}
        };
      }

      // 获取所有源代码文件
      const sourceFiles = getAllFiles(path.join(cwd, 'src'), ['.ts', '.tsx', '.js', '.jsx']);

      // 分析每个文件的依赖
      for (const filePath of sourceFiles) {
        const relativePath = path.relative(cwd, filePath).replace(/\\/g, '/');

        // 分析文件中的导入
        for (const pattern of include) {
          const packageName = typeof pattern === 'string' ? pattern : pattern.source;
          const importedComponents = analyzeImports(filePath, pattern);
          
          if (importedComponents.length > 0) {
            dependencies[packageName].dependencies[relativePath] = importedComponents;
          }
        }
      }

      // 写入分析结果
      const manifestPath = path.resolve(cwd, output);
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            project,
            generatedAt: new Date().toISOString(),
            dependencies
          },
          null,
          2
        )
      );

      // 调用上报函数
      reportDependency(dependencies);

      console.log(`✅ Component manifest generated at: ${manifestPath}`);
    } catch (error) {
      console.error('Failed to generate component manifest:', error);
    }
  });
};