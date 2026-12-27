"""The RAG behind "내 글에 물어보기" of the workspace (``docs/planning/B01_WORKSPACE_LINK.md``).

    library   the posts of one person, held in memory and ready to be searched
    answers   a local language model writes the answer from the pieces that were found
    service   the HTTP API that the backend of the workspace calls

It cuts, indexes and searches with the stages of the lab, but keeps nothing: no post, question or
answer is written to a file or to the log.
"""
