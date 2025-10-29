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

interface RouteInfo {
  [routePath: string]: {
    [filePath: string]: string[];
  };
}

interface PackageInfo {
  [packageName: string]: RouteInfo;
}

interface DependencyManifest {
  project: string;
  generatedAt: string;
  packages: PackageInfo;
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

function getRoutePathFromFile(file: string, routes: any[], cwd: string): string | null {
  const normalizedPath = path.relative(path.join(cwd, 'src/pages'), file).replace(/\.[^/.]+$/, '');
  
  // 直接匹配路由配置
  for (const route of routes) {
    const routeComponent = route.component || '';
    if (normalizedPath === routeComponent) {
      return route.path;
    }
  }

  // 约定式路由匹配
  let routePath = '/' + normalizedPath.replace(/\\|\//g, '/');
  routePath = routePath.replace(/\/index$/, ''); // 移除 index
  routePath = routePath.replace(/\[(.*?)\]/g, ':$1'); // 将 [id] 转换为 :id

  return routePath;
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
    const routes = api.userConfig.routes || [];

    try {
      const manifest: DependencyManifest = {
        project,
        generatedAt: new Date().toISOString(),
        packages: {}
      };

      // 初始化每个包的依赖对象
      for (const pattern of include) {
        const packageName = typeof pattern === 'string' ? pattern : pattern.source;
        manifest.packages[packageName] = {};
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
            // 获取路由路径
            let routePath = '/';
            if (relativePath.startsWith('src/pages/')) {
              const possibleRoute = getRoutePathFromFile(filePath, routes, cwd);
              if (possibleRoute) {
                routePath = possibleRoute;
              }
            }

            // 确保路由路径存在
            manifest.packages[packageName][routePath] = manifest.packages[packageName][routePath] || {};
            manifest.packages[packageName][routePath][relativePath] = importedComponents;
          }
        }
      }

      // 写入分析结果
      const manifestPath = path.resolve(cwd, output);
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(manifest, null, 2)
      );

      console.log(`✅ Component manifest generated at: ${manifestPath}`);
    } catch (error) {
      console.error('Failed to generate component manifest:', error);
    }
  });
};