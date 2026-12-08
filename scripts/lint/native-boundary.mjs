// Architecture rules for the iOS native projection layer (web computes view state,
// native draws it). Existing debt lives in eslint-suppressions.json and may only shrink.
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const APP_UI = '/packages/app-ui/src/';
const GEOMETRY_TOKEN = /radius|width|height|gap|padding|margin|inset|spacing|size|offset/i;
const GEOMETRY_STYLE_PROP = /Radius|Width|Height|Gap|Padding|Margin|Inset/;
const ROLE_LITERALS = new Set(['owner', 'admin', 'member']);

const norm = (file) => String(file ?? '').replaceAll('\\', '/');
const base = (file) => file.slice(file.lastIndexOf('/') + 1);
const isNativeProjection = (file) => file.includes(APP_UI) && /native/.test(base(file));

function importsPlatform(program) {
  return program.body.some(
    (node) =>
      node.type === 'ImportDeclaration' &&
      node.importKind !== 'type' &&
      (node.source.value === '@/platform' || node.source.value === '@silverhand/client'),
  );
}

function literalString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return null;
}

function isParseFloat(callee) {
  if (callee.type === 'Identifier') return callee.name === 'parseFloat';
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Number' &&
    callee.property.name === 'parseFloat'
  );
}

/** Native geometry comes from typed constants or native layout, never from parsed CSS. */
export const nativeCssGeometry = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      cssGeometry:
        'Do not derive geometry for native surfaces from CSS ({{what}}); send a typed constant or let native own the layout.',
    },
  },
  create(context) {
    const file = norm(context.filename);
    if (!file.includes(APP_UI)) return {};
    let active = isNativeProjection(file);
    return {
      Program(program) {
        active = active || importsPlatform(program);
      },
      CallExpression(node) {
        if (!active) return;
        const { callee } = node;
        if (
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.property.name === 'getPropertyValue'
        ) {
          const token = literalString(node.arguments[0]);
          if (token?.startsWith('--') && GEOMETRY_TOKEN.test(token)) {
            context.report({ node, messageId: 'cssGeometry', data: { what: token } });
          }
          return;
        }
        if (isParseFloat(callee)) {
          const arg = node.arguments[0];
          if (
            arg?.type === 'MemberExpression' &&
            !arg.computed &&
            GEOMETRY_STYLE_PROP.test(arg.property.name ?? '')
          ) {
            context.report({ node, messageId: 'cssGeometry', data: { what: arg.property.name } });
          }
        }
      },
      Literal(node) {
        if (active && node.regex && node.regex.pattern.includes('var\\(')) {
          context.report({ node, messageId: 'cssGeometry', data: { what: 'var() regex' } });
        }
      },
    };
  },
};

function resolveModule(file, spec) {
  let target;
  if (spec.startsWith('@/')) {
    target = file.slice(0, file.indexOf(APP_UI) + APP_UI.length) + spec.slice(2);
  } else if (spec.startsWith('.')) {
    target = resolve(dirname(file), spec).replaceAll('\\', '/');
  } else {
    return null;
  }
  for (const candidate of [`${target}.tsx`, `${target}.ts`, `${target}/index.tsx`]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function isWebViewModule(target) {
  if (!target.endsWith('.tsx')) return false;
  const name = base(target);
  if (/native/.test(name) || name.startsWith('use-')) return false;
  return target.includes(`${APP_UI}features/`) || target.includes(`${APP_UI}pages/`);
}

/** Native projections take logic from model modules, never from web view files. */
export const nativeViewLogic = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      viewLogic:
        "'{{name}}' is logic exported from a web view file; move it to a model module (.ts) shared by web and native.",
    },
  },
  create(context) {
    const file = norm(context.filename);
    if (!isNativeProjection(file)) return {};
    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        const target = resolveModule(file, node.source.value);
        if (!target || !isWebViewModule(target)) return;
        for (const spec of node.specifiers) {
          if (spec.type !== 'ImportSpecifier' || spec.importKind === 'type') continue;
          const name = spec.imported.name;
          if (/^[A-Z]/.test(name)) continue;
          context.report({ node: spec, messageId: 'viewLogic', data: { name } });
        }
      },
    };
  },
};

function roleOperand(node) {
  if (node.type === 'Identifier') return /role$/i.test(node.name);
  return node.type === 'MemberExpression' && !node.computed && /role$/i.test(node.property.name);
}

/** Role-to-capability decisions live in *permissions.ts predicates, one per backend gate. */
export const permissionPredicateHome = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      inlineRole:
        "Compare roles only inside a *permissions.ts predicate; call that predicate here instead of checking '{{role}}'.",
    },
  },
  create(context) {
    const file = norm(context.filename);
    if (!file.includes(APP_UI) || /permissions?\.ts$/.test(file)) return {};
    return {
      BinaryExpression(node) {
        if (node.operator !== '===' && node.operator !== '!==') return;
        for (const [value, other] of [
          [node.left, node.right],
          [node.right, node.left],
        ]) {
          const role = literalString(value);
          if (role && ROLE_LITERALS.has(role) && roleOperand(other)) {
            context.report({ node, messageId: 'inlineRole', data: { role } });
            return;
          }
        }
      },
    };
  },
};
