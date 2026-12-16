import type { Editor } from '@tiptap/core'
import { useEditorState } from '@tiptap/react'
import { useState } from 'react'
import { CALLOUT_KINDS, CALLOUT_LABEL } from './nodes'
import { canAddColumn, canAddRow, canDeleteColumn, canDeleteRow, inTable, setColumnAlign, TABLE_LIMITS } from './tables'

interface Props {
  editor: Editor
  disabled: boolean
  onLink: () => void
  onImage: () => void
  onAttachment: () => void
  onLibrary: () => void
}

function Btn(props: { label: string; text: string; active?: boolean; disabled?: boolean; onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      className={`btn btn-quiet a02-tool${props.active ? ' is-active' : ''}`}
      aria-label={props.label}
      aria-pressed={props.active === undefined ? undefined : props.active}
      title={props.title ?? props.label}
      disabled={props.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onClick}
    >
      {props.text}
    </button>
  )
}

/** Formatting toolbar. Wraps onto more rows when narrow (never scrolls the page sideways); rarely used tools sit behind "더 보기". */
export function Toolbar({ editor, disabled, onLink, onImage, onAttachment, onLibrary }: Props) {
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link'),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      codeBlock: e.isActive('codeBlock'),
      heading: [1, 2, 3, 4, 5, 6].find((level) => e.isActive('heading', { level })) ?? 0,
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
      table: inTable(e),
      addCol: inTable(e) && canAddColumn(e),
      addRow: inTable(e) && canAddRow(e),
      delRow: inTable(e) && canDeleteRow(e),
      delCol: inTable(e) && canDeleteColumn(e),
    }),
  })
  const [more, setMore] = useState(false)
  const run = () => editor.chain().focus()
  return (
    <div className="a02-toolbar" role="toolbar" aria-label="서식 도구">
      <div className="a02-tool-group">
        <Btn label="실행 취소" text="↶" disabled={disabled || !st.canUndo} onClick={() => run().undo().run()} title="실행 취소 (Ctrl+Z)" />
        <Btn label="다시 실행" text="↷" disabled={disabled || !st.canRedo} onClick={() => run().redo().run()} title="다시 실행 (Ctrl+Shift+Z)" />
      </div>
      <div className="a02-tool-group">
        <select
          className="a02-tool-select"
          aria-label="문단 스타일"
          disabled={disabled}
          value={st.heading}
          onChange={(e) => {
            const level = Number(e.target.value)
            if (level === 0) run().setParagraph().run()
            else run().setHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 }).run()
          }}
        >
          <option value={0}>본문</option>
          {[1, 2, 3, 4, 5, 6].map((l) => (
            <option key={l} value={l}>{`제목 ${l}`}</option>
          ))}
        </select>
      </div>
      <div className="a02-tool-group">
        <Btn label="굵게" text="B" active={st.bold} disabled={disabled} onClick={() => run().toggleBold().run()} title="굵게 (Ctrl+B)" />
        <Btn label="기울임" text="I" active={st.italic} disabled={disabled} onClick={() => run().toggleItalic().run()} title="기울임 (Ctrl+I)" />
        <Btn label="링크" text="링크" active={st.link} disabled={disabled} onClick={onLink} title="링크 (Ctrl+K)" />
        <Btn label="글머리 목록" text="• 목록" active={st.bullet} disabled={disabled} onClick={() => run().toggleBulletList().run()} />
        <Btn label="이미지 올리기" text="이미지" disabled={disabled} onClick={onImage} />
        <button
          type="button"
          className={`btn btn-quiet a02-tool${more ? ' is-active' : ''}`}
          aria-expanded={more}
          aria-controls="a02-more-tools"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setMore((v) => !v)}
        >
          {more ? '접기' : '더 보기'}
        </button>
      </div>
      {more && (
        <div id="a02-more-tools" className="a02-more">
      <div className="a02-tool-group">
        <Btn label="밑줄" text="U" active={st.underline} disabled={disabled} onClick={() => run().toggleUnderline().run()} title="밑줄 (Ctrl+U)" />
        <Btn label="취소선" text="S" active={st.strike} disabled={disabled} onClick={() => run().toggleStrike().run()} title="취소선 (Ctrl+Shift+S)" />
        <Btn label="코드 서식" text="</>" active={st.code} disabled={disabled} onClick={() => run().toggleCode().run()} title="코드 서식 (Ctrl+E)" />
        <Btn label="번호 목록" text="1. 목록" active={st.ordered} disabled={disabled} onClick={() => run().toggleOrderedList().run()} />
        <Btn label="작업 목록" text="☑ 목록" active={st.task} disabled={disabled} onClick={() => run().toggleTaskList().run()} />
        <Btn label="인용" text="인용" active={st.quote} disabled={disabled} onClick={() => run().toggleBlockquote().run()} />
        <Btn label="코드 블록" text="코드 블록" active={st.codeBlock} disabled={disabled} onClick={() => run().toggleCodeBlock().run()} />
        <Btn label="구분선" text="—" disabled={disabled} onClick={() => run().setHorizontalRule().run()} />
      </div>
      <div className="a02-tool-group">
        <Btn label="표 넣기" text="표" disabled={disabled} onClick={() => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} title={`표 넣기 (최대 ${TABLE_LIMITS.cols}열·${TABLE_LIMITS.rows}행)`} />
        <Btn label="보관함에서 이미지 고르기" text="보관함" disabled={disabled} onClick={onLibrary} />
        <Btn label="첨부 파일 올리기" text="첨부" disabled={disabled} onClick={onAttachment} />
        <select
          className="a02-tool-select"
          aria-label="강조 설명 넣기"
          disabled={disabled}
          value=""
          onChange={(e) => {
            if (e.target.value) run().wrapIn('callout', { kind: e.target.value }).run()
          }}
        >
          <option value="">강조 설명</option>
          {CALLOUT_KINDS.map((k) => (
            <option key={k} value={k}>
              {CALLOUT_LABEL[k]}
            </option>
          ))}
        </select>
        <Btn label="수식 넣기 (문장 안)" text="수식" disabled={disabled} onClick={() => run().insertContent({ type: 'mathInline', attrs: { latex: 'x^2' } }).run()} />
        <Btn label="수식 블록 넣기" text="수식 블록" disabled={disabled} onClick={() => run().insertContent({ type: 'mathBlock', attrs: { latex: 'E = mc^2' } }).run()} />
        <Btn label="Mermaid 도식 넣기" text="도식" disabled={disabled} onClick={() => run().insertContent({ type: 'mermaid', attrs: { code: 'graph TD\n  A[시작] --> B[끝]' } }).run()} />
      </div>
        </div>
      )}
      {st.table && (
        <div className="a02-tool-group" role="group" aria-label="표 편집">
          <Btn label="아래에 행 추가" text="행+" disabled={disabled || !st.addRow} onClick={() => run().addRowAfter().run()} />
          <Btn label="오른쪽에 열 추가" text="열+" disabled={disabled || !st.addCol} onClick={() => run().addColumnAfter().run()} />
          <Btn label="행 삭제" text="행−" disabled={disabled || !st.delRow} onClick={() => run().deleteRow().run()} title="행 삭제 (머리글 행은 지울 수 없음)" />
          <Btn label="열 삭제" text="열−" disabled={disabled || !st.delCol} onClick={() => run().deleteColumn().run()} />
          <Btn label="열 왼쪽 정렬" text="왼쪽" disabled={disabled} onClick={() => setColumnAlign(editor, 'left')} />
          <Btn label="열 가운데 정렬" text="가운데" disabled={disabled} onClick={() => setColumnAlign(editor, 'center')} />
          <Btn label="열 오른쪽 정렬" text="오른쪽" disabled={disabled} onClick={() => setColumnAlign(editor, 'right')} />
          <Btn label="열 정렬 해제" text="정렬 해제" disabled={disabled} onClick={() => setColumnAlign(editor, null)} />
          <Btn label="표 삭제" text="표 삭제" disabled={disabled} onClick={() => run().deleteTable().run()} />
        </div>
      )}
    </div>
  )
}
