import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSIONS } from '@silverhand/shared';
import { HOST_PROTOCOL_VERSION } from '../src/protocol.js';
import { OUTBOUND_PROTOCOL_VERSION } from '../src/outbound-protocol.js';

function exportedConstInitializerText(filePath: string, exportName: string): string | null {
  const sourceText = readFileSync(filePath, 'utf8');
  const ast = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  for (const stmt of ast.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const isExported = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!isExported) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === exportName && decl.initializer) {
        return decl.initializer.getText(ast).trim();
      }
    }
  }
  return null;
}

describe('protocol-versions single authority — host axis derivation', () => {
  it('the daemon wire versions stay equal to the authority (guards bump drift)', () => {
    expect(HOST_PROTOCOL_VERSION).toBe(PROTOCOL_VERSIONS.host);
    expect(OUTBOUND_PROTOCOL_VERSION).toBe(PROTOCOL_VERSIONS.outbound);
  });

  it('derives wire versions directly from PROTOCOL_VERSIONS without numeric re-hardcoding', () => {
    const srcDir = join(__dirname, '..', 'src');
    expect(exportedConstInitializerText(join(srcDir, 'protocol.ts'), 'HOST_PROTOCOL_VERSION')).toBe(
      'PROTOCOL_VERSIONS.host',
    );
    expect(
      exportedConstInitializerText(
        join(srcDir, 'outbound-protocol.ts'),
        'OUTBOUND_PROTOCOL_VERSION',
      ),
    ).toBe('PROTOCOL_VERSIONS.outbound');
  });
});
