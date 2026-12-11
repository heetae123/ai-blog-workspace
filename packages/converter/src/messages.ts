/** User-facing (Korean) warning messages, one per warning code (MODULE_CONTRACTS.md 9.3). */
export const WARNING_MESSAGES: Record<string, string> = {
  A04_SYNTAX_NORMALIZED: "일부 Markdown 문법을 정규 형태로 읽었습니다. 내용은 그대로입니다.",
  A04_IMAGE_BLOCKIFIED: "문단 안의 이미지를 별도 블록으로 분리했습니다.",
  A04_RAW_HTML_PRESERVED: "원시 HTML은 렌더링하지 않고 원문 그대로 보존했습니다.",
  A04_INLINE_HTML_AS_TEXT: "문장 안의 HTML 태그는 글자 그대로 두었습니다.",
  A04_FRONT_MATTER_PRESERVED: "맨 앞의 YAML front matter는 원문 그대로 보존했습니다.",
  A04_FOOTNOTE_UNSUPPORTED: "각주는 지원하지 않아 글자 그대로 두었습니다.",
  A04_EXTERNAL_IMAGE_LINKED: "외부 이미지는 내려받지 않고 주소만 연결했습니다.",
  A04_IMAGE_SRC_REMOVED: "허용되지 않는 이미지 주소라 이미지를 빼고 대체 글자만 남겼습니다.",
  A04_LINK_REMOVED: "허용되지 않는 링크 주소라 링크를 빼고 글자만 남겼습니다.",
  A04_UNDERLINE_DROPPED: "Markdown에는 밑줄이 없어 밑줄을 빼고 글자만 냈습니다.",
  A04_HARD_BREAK_DROPPED: "제목 안의 줄바꿈을 공백으로 바꿨습니다.",
  A04_TABLE_CELL_FLATTENED: "표 칸의 여러 문단을 <br>로 이어 붙였습니다.",
  A04_WHITESPACE_NORMALIZED: "빈 문단이나 서식 경계의 공백을 정리했습니다.",
  A04_RAW_HTML_AS_CODE: "원시 HTML을 GitHub 저장소 보기용 html 코드 블록으로 냈습니다.",
  A04_ASSET_PATH_MISSING: "이 자산에 대응하는 저장소 경로가 없어 출력을 만들 수 없습니다.",
};

export function warningMessage(code: string): string {
  return WARNING_MESSAGES[code] ?? code;
}
