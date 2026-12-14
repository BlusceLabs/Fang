/**
 * Jupyter notebook file types (.ipynb).
 */

/** Kind of a notebook cell. */
export type NotebookCellType = 'code' | 'markdown' | 'raw'

/** Image embedded in a notebook output. */
export type NotebookOutputImage = {
  /** Base64-encoded image bytes. */
  image_data: string
  media_type: 'image/png' | 'image/jpeg'
}

/** Raw output of a notebook cell, as stored in the .ipynb file. */
export type NotebookCellOutput =
  | {
      output_type: 'stream'
      name?: string
      text?: string | string[]
    }
  | {
      output_type: 'execute_result' | 'display_data'
      data?: Record<string, unknown>
      metadata?: Record<string, unknown>
      execution_count?: number | null
    }
  | {
      output_type: 'error'
      ename: string
      evalue: string
      traceback: string[]
    }

/** One cell of a .ipynb file. */
export type NotebookCell = {
  /** Stable cell id (nbformat >= 4.5). */
  id?: string
  cell_type: NotebookCellType
  source: string | string[]
  metadata?: Record<string, unknown>
  execution_count?: number | null
  outputs?: NotebookCellOutput[]
}

/** Parsed .ipynb document. */
export type NotebookContent = {
  cells: NotebookCell[]
  metadata: {
    language_info?: {
      name?: string
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  nbformat: number
  nbformat_minor: number
}

/** Processed cell output ready to be shown to the model. */
export type NotebookCellSourceOutput = {
  output_type: string
  text?: string
  image?: NotebookOutputImage
}

/** Processed cell ready to be shown to the model. */
export type NotebookCellSource = {
  cellType: NotebookCellType
  source: string
  execution_count?: number
  cell_id: string
  language?: string
  outputs?: NotebookCellSourceOutput[]
}
