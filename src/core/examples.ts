import type { ResolvedMode } from './types.js';

export interface CourseExample {
  id: string;
  title: string;
  sourceRef: string;
  mode: ResolvedMode;
  description: string;
  code: string;
}

export const COURSE_EXAMPLES: readonly CourseExample[] = [
  {
    id: 'add-two',
    title: 'Add Two Numbers (Lec 14)',
    sourceRef: 'Lecture 14 / Table 6.5',
    mode: 'asm',
    description: 'Adds 83 + (-23) = 60 (0x003C) and stores the result in Z.',
    code: `        ORG 0       / Origin of program is location 0
        LDA X       / Load first operand into AC
        ADD Y       / Add second operand to AC
        STA Z       / Store sum in location Z
        HLT         / Halt computer
X,      DEC 83      / First operand (0053)
Y,      DEC -23     / Second operand (FFE9)
Z,      DEC 0       / Sum stored here (003C)
        END         / End of symbolic program`,
  },
  {
    id: 'tut10-61',
    title: 'Tutorial 10 Q6.1',
    sourceRef: 'Tutorial 10 / Problem 6.1',
    mode: 'symbolic',
    description: 'Explicit hex addresses with symbolic opcodes (no labels).',
    code: `010 CLA
011 ADD 016
012 BUN 014
013 HLT
014 AND 017
015 BUN 013
016 C1A5
017 93C6`,
  },
  {
    id: 'loop-sum',
    title: 'Pointer Loop Sum (Lec 15)',
    sourceRef: 'Lecture 15 / Slide 7',
    mode: 'asm',
    description: 'Sums 4 numbers using a pointer (ADD PTR I) and negative counter (ISZ CTR).',
    code: `        ORG 100
        LDA ADS     / Load start address of array
        STA PTR     / Store in pointer
        LDA NBR     / Load -4
        STA CTR     / Store in counter
        CLA         / Clear AC
LOP,    ADD PTR I   / Indirect add M[M[PTR]] to AC
        ISZ PTR     / Increment pointer
        ISZ CTR     / Increment counter; skip if 0
        BUN LOP     / Repeat loop
        STA SUM     / Store sum
        HLT
ADS,    HEX 150     / Base address of operands
PTR,    HEX 0       / Pointer
NBR,    DEC -4      / Negative count
CTR,    HEX 0       / Loop counter
SUM,    HEX 0       / Result (10 + 20 + 30 + 40 = 100 = 0064)
        ORG 150
        DEC 10
        DEC 20
        DEC 30
        DEC 40
        END`,
  },
  {
    id: 'subroutine-sh4',
    title: 'Subroutine SH4 (Lec 17)',
    sourceRef: 'Lecture 17 / Slide 4',
    mode: 'asm',
    description: 'Calls subroutine SH4 twice to shift X and Y left by 4 bits.',
    code: `        ORG 100
        LDA X       / Load X
        BSA SH4     / Call subroutine SH4
        STA X       / Store shifted X (2340)
        LDA Y       / Load Y
        BSA SH4     / Call subroutine SH4 again
        STA Y       / Store shifted Y (3210)
        HLT
X,      HEX 1234
Y,      HEX 4321
SH4,    HEX 0       / Return address slot
        CIL
        CIL
        CIL
        CIL
        AND MSK     / Mask low 4 bits to 0
        BUN SH4 I   / Return indirectly
MSK,    HEX FFF0
        END`,
  },
  {
    id: 'indirect-add',
    title: 'Final Sample A Q2.1 (Indirect ADD)',
    sourceRef: 'Final Sample A / Q2.1',
    mode: 'symbolic',
    description: 'Trace indirect ADD (93AD): M[3AD]=03B5, M[3B5]=3B9F, AC=2EC3 -> 6A62.',
    code: `3AF LDA 3B6
3B0 ADD 3AD I
3B1 HLT
3AD 03B5
3B5 3B9F
3B6 2EC3`,
  },
];
