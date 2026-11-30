import { describe, expect, it } from 'bun:test';
import {
  formatOutlook,
  parseBlsTable,
  parseCsv,
  parseCrosswalk,
  selectTasks,
  type OnetTask,
} from '../../../scripts/build-career-facts';

describe('parseBlsTable', () => {
  const html = `
    <TR>
      <TD class="cellLeft">Software developers</TD>
      <TD>15-1252</TD>
      <TD>1,717.8</TD>
      <TD>1,892.6</TD>
      <TD>174.7</TD>
      <TD>10.2</TD>
      <TD>95.3</TD>
      <TD>$135,980</TD>
      <TD>Bachelor's degree</TD>
    </TR>
    <TR>
      <TD>Total, all occupations</TD>
      <TD>00-0000</TD>
      <TD>170,280.8</TD>
      <TD>176,198.5</TD>
      <TD>5,917.6</TD>
      <TD>3.5</TD>
      <TD>17,461.8</TD>
      <TD>$50,980</TD>
      <TD>-</TD>
    </TR>`;

  it('reads the detailed SOC rows and ignores the all-occupations total', () => {
    const rows = parseBlsTable(html);
    expect([...rows.keys()]).toEqual(['15-1252']);
    const row = rows.get('15-1252');
    expect(row?.employment).toBe(1717.8);
    expect(row?.projected).toBe(1892.6);
    expect(row?.percent).toBe(10.2);
    expect(row?.openings).toBe(95.3);
    expect(row?.wage).toBe('$135,980');
    expect(row?.entryEducation).toBe("Bachelor's degree");
  });
});

describe('formatOutlook', () => {
  it('builds a US-specific BLS sentence with counts and wage', () => {
    const outlook = formatOutlook({
      soc: '15-1252',
      employment: 1717.8,
      projected: 1892.6,
      change: 174.7,
      percent: 10.2,
      openings: 95.3,
      wage: '$135,980',
      entryEducation: "Bachelor's degree",
    });
    expect(outlook).toBe(
      'US outlook (BLS): employment projected to change +10.2% from 2025 to 2035 ' +
        '(+174,700 jobs; about 95,300 openings per year; median annual wage $135,980 (May 2025)).',
    );
  });

  it('handles a decline', () => {
    const outlook = formatOutlook({
      soc: '43-4051',
      employment: 100,
      projected: 90,
      change: -10,
      percent: -3.2,
      openings: 12.3,
      wage: '$40,000',
      entryEducation: 'High school diploma',
    });
    expect(outlook).toContain('change -3.2%');
    expect(outlook).toContain('(-10,000 jobs');
  });

  it('returns null when the projection is missing', () => {
    expect(formatOutlook(undefined)).toBeNull();
  });
});

describe('parseCrosswalk', () => {
  it('reads quoted CSVs with embedded commas and the match type', () => {
    const csv = [
      'Mapping project name,ESCO-O*NET Crosswalk,,,,,',
      ',,,,,,',
      ',,,,,,',
      'O*NET Id,O*NET Title,O*NET Description,ESCO or ISCO URI,ESCO or ISCO Title,ESCO or ISCO Description,Type of Match',
      '11-1011.00,Chief Executives,"Determine, formulate and direct.",http://data.europa.eu/esco/occupation/abc,chief executive officer,"Hold, plan, direct.",exactMatch',
      '11-1011.00,Chief Executives,"Determine, formulate and direct.",http://data.europa.eu/esco/isco/C1112,legislators,na,narrowMatch',
    ].join('\r\n');
    const rows = parseCrosswalk(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      onet: '11-1011.00',
      onetTitle: 'Chief Executives',
      escoUri: 'http://data.europa.eu/esco/occupation/abc',
      escoTitle: 'chief executive officer',
      match: 'exactMatch',
    });
  });

  it('parses quoted fields and doubled quotes', () => {
    expect(parseCsv('a,"b,c","d""e"\r\nf,g,h\n')).toEqual([
      ['a', 'b,c', 'd"e'],
      ['f', 'g', 'h'],
    ]);
  });
});

describe('selectTasks', () => {
  const tasks: OnetTask[] = [
    { id: 'a', text: 'Core low importance', core: true, order: 1 },
    { id: 'b', text: 'Core high importance', core: true, order: 2 },
    { id: 'c', text: 'Supplemental high importance', core: false, order: 3 },
  ];
  const importance = new Map([
    ['11-1011.00\ta', 3],
    ['11-1011.00\tb', 4.5],
    ['11-1011.00\tc', 4.9],
  ]);

  it('ranks core tasks by importance and fills gaps with supplemental ones', () => {
    expect(selectTasks(tasks, importance, '11-1011.00')).toEqual([
      'Core high importance',
      'Core low importance',
      'Supplemental high importance',
    ]);
  });

  it('caps at eight tasks and drops duplicates', () => {
    const many: OnetTask[] = Array.from({ length: 10 }, (_, index) => ({
      id: `t${index}`,
      text: index === 9 ? 'Core low importance' : `Task ${index}`,
      core: true,
      order: index,
    }));
    const picked = selectTasks(many, new Map(), 'x');
    expect(picked).toHaveLength(8);
    expect(new Set(picked).size).toBe(picked.length);
  });
});
