
pipeline {
    agent any

    stages {
        stage('Checkout') {
            steps {
                echo 'GitHub connection successful!'
            }
        }

        stage('Read Risk Level') {
            steps {
                script {
                    def level = readFile('risk_level.txt').trim().toUpperCase()

                    if (!(level in ['LOW', 'HIGH'])) {
                        error("Invalid risk level: ${level}. Use LOW or HIGH.")
                    }

                    env.RISK_LEVEL = level
                    env.GATEKEEPER_DECISION = 'NOT_EVALUATED'
                    echo "Selected Risk Level: ${env.RISK_LEVEL}"
                }
            }
        }

        stage('Docker Build') {
            steps {
                script {
                    if (env.RISK_LEVEL == 'LOW') {
                        env.BUILD_IMAGE = 'risk-aware-backend:v1'
                        sh 'docker build -t risk-aware-backend:v1 -f backend/Dockerfile .'
                    } else {
                        env.BUILD_IMAGE = 'risk-aware-backend:high'
                        sh 'docker build -t risk-aware-backend:high -f Dockerfile.high .'
                    }
                }
            }
        }

        stage('Trivy Vulnerability Scan') {
            steps {
                script {
                    def scanStatus = sh(
                        script: "trivy image --scanners vuln --severity HIGH,CRITICAL --exit-code 1 ${env.BUILD_IMAGE}",
                        returnStatus: true
                    )

                    env.TRIVY_EXIT_CODE = "${scanStatus}"
                }
            }
        }

        stage('Risk Gatekeeper') {
            steps {
                script {
                    if (env.TRIVY_EXIT_CODE == '1') {
                        env.GATEKEEPER_DECISION = 'REJECTED'
                        error('GATEKEEPER REJECTED: HIGH OR CRITICAL VULNERABILITIES FOUND. Deployment blocked!')
                    } else if (env.TRIVY_EXIT_CODE == '0') {
                        env.GATEKEEPER_DECISION = 'APPROVED'
                        echo 'GATEKEEPER APPROVED: No HIGH or CRITICAL vulnerabilities.'
                    } else {
                        env.GATEKEEPER_DECISION = 'REJECTED'
                        error('GATEKEEPER REJECTED: Trivy scan failed!')
                    }
                }
            }
        }

        stage('Docker Deploy') {
            when {
                expression {
                    env.RISK_LEVEL == 'LOW' &&
                    env.GATEKEEPER_DECISION == 'APPROVED'
                }
            }
            steps {
                sh '''
                    set -eu

                    if docker container inspect risk-backend >/dev/null 2>&1; then
                        docker stop risk-backend
                        docker rename risk-backend risk-backend-previous
                    fi

                    if ! docker run -d --restart unless-stopped \
                        --name risk-backend \
                        -p 5000:5000 \
                        -v /opt/risk-aware:/app/status \
                        -v /opt/risk-aware/dashboard-api-token:/run/secrets/dashboard-api-token:ro \
                        risk-aware-backend:v1; then

                        if docker container inspect risk-backend-previous >/dev/null 2>&1; then
                            docker rename risk-backend-previous risk-backend
                            docker start risk-backend
                        fi
                        exit 1
                    fi

                    HEALTHY=0

                    for i in $(seq 1 15); do
                        if curl -fsS http://localhost:5000/api/status >/dev/null; then
                            HEALTHY=1
                            break
                        fi
                        sleep 2
                    done

                    if [ "$HEALTHY" -ne 1 ]; then
                        docker rm -f risk-backend || true

                        if docker container inspect risk-backend-previous >/dev/null 2>&1; then
                            docker rename risk-backend-previous risk-backend
                            docker start risk-backend-previous || true
                        fi
                        exit 1
                    fi

                    if docker container inspect risk-backend-previous >/dev/null 2>&1; then
                        docker rm -f risk-backend-previous
                    fi

                    echo 'LOW-risk backend deployed successfully!'
                '''
            }
        }

        stage('Complete') {
            steps {
                echo "Risk level ${env.RISK_LEVEL} pipeline completed!"
            }
        }
    }

    post {
        always {
            script {
                if (env.RISK_LEVEL in ['LOW', 'HIGH']) {
                    def decision = env.GATEKEEPER_DECISION ?: 'NOT_EVALUATED'
                    def buildResult = currentBuild.currentResult ?: 'FAILURE'

                    def summary = decision == 'REJECTED' ?
                        'Jenkins Gatekeeper rejected this build. Deployment blocked.' :
                        decision == 'APPROVED' && buildResult == 'SUCCESS' ?
                        'Jenkins Gatekeeper approved this build. Pipeline completed successfully.' :
                        decision == 'APPROVED' ?
                        'Gatekeeper approved the build, but a later pipeline stage failed.' :
                        'Pipeline failed before a Gatekeeper decision was made.'

                    def logs = [
                        "Jenkins build: ${env.BUILD_NUMBER}",
                        "Risk level: ${env.RISK_LEVEL}",
                        "Trivy exit code: ${env.TRIVY_EXIT_CODE ?: 'Not available'}",
                        "Gatekeeper decision: ${decision}",
                        "Pipeline result: ${buildResult}"
                    ]

                    withCredentials([string(
                        credentialsId: 'dashboard-api-token',
                        variable: 'DASHBOARD_TOKEN'
                    )]) {
                        writeJSON(
                            file: 'pipeline-result.json',
                            json: [
                                risk_level: env.RISK_LEVEL,
                                gatekeeper_decision: decision,
                                build_result: buildResult,
                                build_number: env.BUILD_NUMBER,
                                summary: summary,
                                logs: logs,
                                target_environment: 'EC2'
                            ]
                        )

                        sh '''
                            set +x
                            curl -sS -f \
                                -X POST \
                                http://localhost:5000/api/pipeline-result \
                                -H "Authorization: Bearer $DASHBOARD_TOKEN" \
                                -H "Content-Type: application/json" \
                                --data-binary @pipeline-result.json
                        '''
                    }
                } else {
                    echo 'Risk level unavailable. Dashboard result was not published.'
                }
            }
        }
    }
}
